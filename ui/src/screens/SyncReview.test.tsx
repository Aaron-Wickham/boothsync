import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { EngineEvent, Project, SyncReason, SyncResult, SyncWindow } from "../api/types";
import { chooseWaveMode, resetWaveMode } from "../lib/waveMode";
import { toRecording } from "../lib/syncMap";
import { SYNC_TOUR } from "./syncTour";
import { SYNC_SHORTCUTS } from "../lib/shortcuts";
import { cam, job, project, rec, sync } from "../test/fixtures";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      getProject: vi.fn(), projectJobs: vi.fn(), cancelJob: vi.fn(), retryJob: vi.fn(), health: vi.fn(),
      waveform: vi.fn(), getEnvelope: vi.fn(), nudge: vi.fn(), setManualOffset: vi.fn(), acceptSync: vi.fn(), unacceptSync: vi.fn(), resync: vi.fn(), resyncOne: vi.fn(),
    },
    subscribe: vi.fn(),
  };
});

const player = vi.hoisted(() => ({
  prime: vi.fn(),
  start: vi.fn(async () => {}),
  stop: vi.fn(),
  position: vi.fn(() => null),
  header: vi.fn(() => null),
  onEnded: vi.fn(),
  dispose: vi.fn(),
}));
vi.mock("../lib/audition", () => ({ createAuditionPlayer: () => player }));

import { api, subscribe } from "../api/client";
import { quiet } from "../test/quiet";
import App from "../App";

const a = vi.mocked(api);
let emit: (e: EngineEvent) => void = () => {};
const FRAME = 1001 / 30000;

const win = (rec_t: number, offset_s: number, score: number, inlier = true): SyncWindow => ({ rec_t, offset_s, score, inlier });
const fitted = (over: Partial<SyncResult>): SyncResult => ({ ...sync("ok", 0.97), ...over });

const cam1Sync = fitted({
  offset_s: -64.68, drift_ppm: -17.8, confidence: 0.97,
  windows: [win(100, -64.68 + 100 * -17.8e-6, 0.99), win(130, -64.68 + 130 * -17.8e-6 + 0.004, 0.81), win(160, -64.4, 0.2, false), win(190, -64.68 + 190 * -17.8e-6, 0.95)],
});
const cam2Sync = fitted({ offset_s: -60.72, drift_ppm: 26.1, confidence: 0.48, status: "needs_review", windows: [win(100, -60.72 + 100 * 26.1e-6, 0.5)] });

const set012 = (over: Partial<Project> = {}) =>
  project({
    cameras: [
      cam("Cam 1", [rec("r1", { files: ["/Volumes/T7/012/GX010021.MP4"], duration_s: 1491 })], "c1"),
      cam("Cam 2", [rec("r2", { files: ["/Volumes/T7/012/GX010044.MP4", "/Volumes/T7/012/GX020044.MP4"], duration_s: 1491 })], "c2"),
      cam("Cam 3", [rec("r3", { files: ["/Volumes/T7/012/GX010051.MP4"], duration_s: 1200 })], "c3"),
    ],
    sync: { r1: cam1Sync, r2: cam2Sync, r3: sync("manual_required", 0) },
    ...over,
  });

function Where() {
  const l = useLocation();
  return <span data-testid="where">{l.pathname + l.search}</span>;
}
function renderScreen(path = "/p/p1/sync") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <Where />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  player.start.mockImplementation(async () => {});
  player.position.mockReturnValue(null);
  vi.mocked(subscribe).mockImplementation((cb) => {
    emit = cb;
    return () => {};
  });
  a.getProject.mockResolvedValue(set012());
  a.projectJobs.mockResolvedValue([]);
  a.waveform.mockResolvedValue({ peaks: [0, 0] });
  a.getEnvelope.mockResolvedValue({ values: [0, 1, 0.5, 0], peak_abs: 0.1, full_peak_abs: 0.5 });
  resetWaveMode();
  // the Sync tour opens on a first visit; these tests are about the screen behind it (its own tests clear this)
  localStorage.setItem("boothsync:tour:sync", "1");
});
afterEach(() => {
  document.title = "";
});

const grid = () => screen.getByRole("grid", { name: "Cameras" });
/** The cameras' rows (the "All cameras" row above them is allRow). */
const rows = () => within(grid()).getAllByRole("row").slice(1).filter((r) => r.getAttribute("data-rec") !== "all");
const allRow = () => within(grid()).getAllByRole("row").find((r) => r.getAttribute("data-rec") === "all")!;
/** A recording's card, by its camera's name (the list is in camera order, then time: never by urgency). */
const rowOf = (camera: string) => rows().find((r) => within(r).queryByText(camera))!;
const inspector = () => screen.getByRole("region", { name: /^Check / });
const strip = () => screen.getByRole("region", { name: "Next step" });
const PLAY = /^Play( to check)?$/;
/** Loaded, with the guided fix and its More tools open ("Looks off?" first, on a camera that is fine). */
const ready = async () => {
  await screen.findByRole("button", { name: PLAY });
  if (!screen.queryByRole("button", { name: "More tools" })) {
    const row = rows().find((r) => r.getAttribute("aria-selected") === "true")!;
    await userEvent.click(within(row).getByRole("button", { name: /looks off\?$/ }));
    // focus lands on the panel's heading a frame later: wait, so it can't move in the middle of a test
    await waitFor(() => expect(within(inspector()).getByRole("heading", { level: 2 })).toHaveFocus());
  }
  const fold = screen.getByRole("button", { name: "More tools" });
  if (fold.getAttribute("aria-expanded") === "false") await userEvent.click(fold);
  act(() => fold.blur()); // Space on the button itself folds it
};
/** Nudge with the keys: ⌥→ / ⌥← one frame, with ⇧ 10 ms. */
const nudgeKey = async (later = true, small = false) => {
  await screen.findByRole("button", { name: PLAY });
  const arrow = later ? "{ArrowRight}" : "{ArrowLeft}";
  await userEvent.keyboard(small ? `{Alt>}{Shift>}${arrow}{/Shift}{/Alt}` : `{Alt>}${arrow}{/Alt}`);
};
/** Presses a button of the fix (its tools are open). */
const recordingAction = (name: string) => userEvent.click(within(inspector()).getByRole("button", { name }));
// a variable path: Vite rewrites a literal new URL(..., import.meta.url) into a served asset URL
const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
/** The panel's text outside More tools. */
const mainText = () => {
  const c = inspector().cloneNode(true) as HTMLElement;
  c.querySelectorAll(".sync-tools, .sr-only").forEach((d) => d.remove());
  return c.textContent ?? "";
};
/** The header's "Sync all again": a plain button (one action is never a menu); "…" only when it asks first. */
const syncAllAgain = async () => screen.findByRole("button", { name: /^Sync all again…?$/ });
const onePrimary = () => expect(document.querySelectorAll(".btn.primary")).toHaveLength(1);
/** A master as long as a set (the fixture's is 100 s), so the master time can move around 10 minutes in. */
const longMaster = (p: Project): Project => ({ ...p, master_audio: { ...p.master_audio!, duration_s: 3600 } });
const allChecked = () => set012({ sync: { r1: cam1Sync, r2: { ...cam2Sync, status: "ok" }, r3: { ...sync("manual", 1), offset_s: -7 } } });

describe("Sync review: all cameras", () => {
  const allView = () => screen.getByRole("region", { name: "Check all cameras" });

  it("opens on every camera at once when nothing needs a look", async () => {
    a.getProject.mockResolvedValue(allChecked());
    renderScreen();
    await screen.findByRole("grid", { name: "Cameras" });
    expect(allRow()).toHaveAttribute("aria-selected", "true");
    expect(within(allRow()).getByText("Play them together")).toBeInTheDocument();
    expect(within(allView()).getByRole("heading", { name: "All cameras" })).toBeInTheDocument();
    // one picture for each camera, by name, and one Play
    for (const name of ["Cam 1", "Cam 2", "Cam 3"]) expect(within(allView()).getByRole("button", { name })).toBeInTheDocument();
    expect(within(allView()).getByRole("button", { name: "Play to check" })).toBeEnabled();
    expect(within(allView()).getByText("The hands should match the music.")).toBeInTheDocument();
    expect(screen.getByTestId("where")).not.toHaveTextContent("rec=");
  });

  it("plays the music at the start, the middle or the end of what the cameras share", async () => {
    a.getProject.mockResolvedValue(allChecked());
    renderScreen();
    await screen.findByRole("grid", { name: "Cameras" });
    const from = within(allView()).getByRole("radiogroup", { name: "Play from" });
    expect(within(from).getByRole("radio", { name: "Middle" })).toHaveAttribute("aria-checked", "true");
    await userEvent.click(within(allView()).getByRole("button", { name: "Play to check" }));
    await waitFor(() => expect(player.start).toHaveBeenCalled());
    const lastUrl = () => (player.start.mock.calls.at(-1) as unknown as [{ masterUrl: string }])[0].masterUrl;
    const middle = lastUrl();
    expect(middle).toContain("master");
    expect(within(allView()).getByRole("button", { name: "Stop" })).toBeInTheDocument();
    await userEvent.click(within(from).getByRole("radio", { name: "End" }));
    await waitFor(() => expect(lastUrl()).not.toBe(middle));
  });

  it("a camera's name on its picture opens that camera alone", async () => {
    a.getProject.mockResolvedValue(allChecked());
    renderScreen();
    await screen.findByRole("grid", { name: "Cameras" });
    await userEvent.click(within(allView()).getByRole("button", { name: "Cam 2" }));
    expect(rowOf("Cam 2")).toHaveAttribute("aria-selected", "true");
    expect(within(inspector()).getByRole("heading", { name: /Cam 2/ })).toBeInTheDocument();
    expect(screen.getByTestId("where")).toHaveTextContent("rec=r2");
  });

  it("the row counts the cameras that need a look, and their pictures are marked", async () => {
    renderScreen();
    await screen.findByRole("grid", { name: "Cameras" });
    expect(within(allRow()).getByText("2 need a look")).toBeInTheDocument();
    // the one that needs you most is open, not the overview
    expect(allRow()).toHaveAttribute("aria-selected", "false");
    await userEvent.click(within(allRow()).getByText("All cameras"));
    expect(within(allView()).getByRole("button", { name: "Cam 2 needs a look" })).toBeInTheDocument();
    expect(within(allView()).getByRole("button", { name: "Cam 1" })).toBeInTheDocument();
  });

  it("↑ from the first camera reaches All cameras, ↓ comes back", async () => {
    a.getProject.mockResolvedValue(allChecked());
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("grid", { name: "Cameras" });
    await userEvent.keyboard("{ArrowUp}");
    expect(allRow()).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{ArrowDown}");
    expect(rows()[0]).toHaveAttribute("aria-selected", "true");
  });

  it("one camera has no All cameras row", async () => {
    a.getProject.mockResolvedValue(project({ cameras: [cam("Cam 1", [rec("r1", { files: ["/x/a.MP4"] })], "c1")], sync: { r1: cam1Sync } }));
    renderScreen();
    await screen.findByRole("grid", { name: "Cameras" });
    expect(within(grid()).getAllByRole("row").some((r) => r.getAttribute("data-rec") === "all")).toBe(false);
    expect(within(inspector()).getByRole("heading", { name: /Cam 1/ })).toBeInTheDocument();
  });
});

describe("Sync review: table", () => {
  it("lists the cameras in their own order and opens the one that needs you most", async () => {
    renderScreen();
    await screen.findByRole("grid", { name: "Cameras" });
    const r = rows();
    // the cameras as on Import, whatever each needs: a row never moves because of its status
    expect(within(r[0]).getByText("Cam 1")).toBeInTheDocument();
    expect(within(r[0]).getByText("In time")).toBeInTheDocument();
    expect(within(r[1]).getByText("Cam 2")).toBeInTheDocument();
    expect(within(r[1]).getByText("Not sure about this one")).toBeInTheDocument();
    expect(within(r[2]).getByText("Cam 3")).toBeInTheDocument();
    expect(within(r[2]).getByText("Needs lining up")).toBeInTheDocument();
    // the one opened first is the one that needs you most
    expect(r[2]).toHaveAttribute("aria-selected", "true");
  });

  it("a row is one fact in plain words, and 'Looks off?' only where the sync is fine", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r2: { ...cam2Sync, reasons: [{ code: "low_agreement", short: "Weak match", detail: "d", level: "warn" }] } } }));
    renderScreen();
    await screen.findByRole("grid", { name: "Cameras" });
    // no file names or start times in the list; the one number is how sure a match by sound is
    expect(grid().textContent).not.toMatch(/ppm|windows|GX01|the music|Weak match/);
    expect(within(rowOf("Cam 1")).getByText("97% sure")).toBeInTheDocument();
    expect(rowOf("Cam 2").textContent).not.toMatch(/%/);
    expect(within(rowOf("Cam 1")).getByRole("button", { name: "Cam 1 looks off?" })).toHaveAttribute("aria-expanded", "false");
    expect(within(rowOf("Cam 2")).queryByRole("button")).toBeNull();
    expect(within(rowOf("Cam 3")).queryByRole("button")).toBeNull();
  });

  it("a camera with two recordings is one row, by the one that needs you; the picture's panel switches between its parts", async () => {
    const p = set012({ sync: { ...set012().sync, r1b: { ...cam2Sync } } });
    p.cameras[0].recordings.push(rec("r1b", { files: ["/Volumes/T7/012/GX010022.MP4"], duration_s: 600 }));
    a.getProject.mockResolvedValue(p);
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("grid", { name: "Cameras" });
    expect(rows()).toHaveLength(3);
    expect(within(rowOf("Cam 1")).getByText("Not sure about this one")).toBeInTheDocument();
    const parts = within(inspector()).getByRole("radiogroup", { name: "Cam 1 recordings" });
    expect(within(parts).getByRole("radio", { name: "Part 1" })).toHaveAttribute("aria-checked", "true");
    expect(within(inspector()).getByRole("button", { name: "Play to check" })).toBeInTheDocument();
    await userEvent.click(within(parts).getByRole("radio", { name: "Part 2" }));
    expect(screen.getByTestId("where")).toHaveTextContent("rec=r1b");
    expect(within(inspector()).getByText("Not sure about this one. Play it and check.")).toBeInTheDocument();
    // and the other camera's row leads back to the one that needs you
    await userEvent.click(within(rowOf("Cam 2")).getByText("Cam 2"));
    await userEvent.click(within(rowOf("Cam 1")).getByText("Cam 1"));
    expect(screen.getByTestId("where")).toHaveTextContent("rec=r1b");
  });

  it("a camera with no sound says so", async () => {
    const p = set012();
    p.cameras[2].recordings[0].media = p.cameras[2].recordings[0].media.map((m) => ({ ...m, has_audio: false }));
    a.getProject.mockResolvedValue(p);
    renderScreen();
    await screen.findByRole("grid", { name: "Cameras" });
    expect(within(rowOf("Cam 3")).getByText("No sound, needs lining up")).toBeInTheDocument();
    expect(within(inspector()).getByText("No sound on this camera. Line it up by eye.")).toBeInTheDocument();
  });

  it("?rec= preselects a recording", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("grid", { name: "Cameras" });
    expect(rowOf("Cam 1")).toHaveAttribute("aria-selected", "true");
    expect(within(inspector()).getByRole("heading", { name: /Cam 1/ })).toBeInTheDocument();
  });

  it("↓ and ⇧N move the selection without re-sorting", async () => {
    renderScreen();
    await screen.findByRole("grid", { name: "Cameras" });
    // Cam 3 (the last card) is open first: ↑ walks up the list
    await userEvent.keyboard("{ArrowUp}");
    expect(rows()[1]).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{ArrowUp}");
    expect(rows()[0]).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("N"); // Caps Lock N, no Shift: nothing
    expect(rows()[0]).toHaveAttribute("aria-selected", "true");
    // ⇧N: the next one that needs you, down the list from here
    await userEvent.keyboard("{Shift>}N{/Shift}");
    expect(rows()[1]).toHaveAttribute("aria-selected", "true");
    expect(rows().map((r) => r.textContent?.match(/Cam \d/)?.[0])).toEqual(["Cam 1", "Cam 2", "Cam 3"]);
  });

  it("shows a running sync with a progress bar", async () => {
    a.projectJobs.mockResolvedValue([job("j1", { kind: "sync", target: "r1", status: "running", progress: 0.4 })]);
    renderScreen();
    await screen.findByRole("grid", { name: "Cameras" });
    expect(within(rowOf("Cam 1")).getByText("Syncing 40%")).toBeInTheDocument();
    expect(within(rowOf("Cam 1")).getByRole("progressbar")).toBeInTheDocument();
  });

  it("invites the user to Import when there are no recordings", async () => {
    a.getProject.mockResolvedValue(project());
    renderScreen();
    expect(await screen.findByRole("heading", { name: "No footage yet" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to Import" })).toHaveAttribute("href", "/p/p1/import");
  });

  it("says it once when nothing is imported: no second line about the music (e2e)", async () => {
    a.getProject.mockResolvedValue(project({ master_audio: null }));
    renderScreen();
    expect(await screen.findByRole("heading", { name: "Nothing imported yet" })).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Go to Import" })).toHaveLength(1);
    expect(screen.queryByText(/Add the music/)).toBeNull();
  });

  it("asks for the master when it is unset, and Continue goes through the soft gate", async () => {
    a.getProject.mockResolvedValue(set012({ master_audio: null }));
    renderScreen();
    await screen.findByRole("grid", { name: "Cameras" });
    expect(strip()).toHaveTextContent("Add the music first");
    expect(strip()).toHaveTextContent("Every camera syncs to it.");
    expect(within(strip()).getByRole("link", { name: "Go to Import" })).toHaveAttribute("href", "/p/p1/import");
    expect(await syncAllAgain()).toBeDisabled();
    const cont = screen.getByRole("button", { name: "Next: Drops" });
    expect(cont).toBeEnabled();
    await userEvent.click(cont);
    expect(screen.getByRole("dialog", { name: /still needs? you$/ })).toBeInTheDocument();
  });
});

describe("Sync review: inspector", () => {
  it("defaults the check point to the lowest-scoring inlier and moves with ] and [", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    const list = screen.getByRole("listbox", { name: "Check points" });
    const opts = within(list).getAllByRole("option");
    expect(opts).toHaveLength(4);
    expect(opts[1]).toHaveAttribute("aria-selected", "true");
    expect(opts[1]).toHaveAccessibleName("Spot at 2:10, 4.0 ms above the line, listened");
    expect(opts[2]).toHaveAccessibleName(/doesn't agree$/);
    await userEvent.keyboard("]");
    expect(within(list).getAllByRole("option")[2]).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("[[[["); // "[[" types one "["
    expect(within(list).getAllByRole("option")[0]).toHaveAttribute("aria-selected", "true");
  });

  it("fetches master peaks in master time and camera peaks in recording time", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    await userEvent.keyboard("b"); // Beats is the default view
    const masterT = -64.68 + 130 * (1 - 17.8e-6);
    await waitFor(() => expect(a.waveform).toHaveBeenCalledWith("p1", "r1", expect.any(Number), expect.any(Number), expect.any(Number)));
    const m = a.waveform.mock.calls.find((c) => c[1] === "master")!;
    expect(m[2]).toBeCloseTo(masterT - 2, 6);
    expect(m[3]).toBeCloseTo(masterT + 2, 6);
    const c = a.waveform.mock.calls.find((x) => x[1] === "r1")!;
    expect(c[2]).toBeCloseTo(128, 3);
    expect(c[3]).toBeCloseTo(132, 3);
    expect(screen.getByRole("img", { name: /Music and Cam 1 waveforms, 4 s around/ })).toBeInTheDocument();
  });

  it("says when the beats can't load and tries again", async () => {
    a.getEnvelope.mockRejectedValue(new ApiError(422, "envelope_failed", "boom"));
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    expect(await screen.findByText("Couldn't load the beats.")).toBeInTheDocument();
    a.getEnvelope.mockResolvedValue({ values: [0, 1, 0.5, 0], peak_abs: 0.1, full_peak_abs: 0.5 });
    await userEvent.click(within(inspector()).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByText("Couldn't load the beats.")).not.toBeInTheDocument());
  });

  it("pressing +1 frame at 29.97 fps nudges by 1001/30000 s, optimistically", async () => {
    let resolve!: (r: SyncResult) => void;
    a.nudge.mockImplementation(() => new Promise((r) => (resolve = r)));
    renderScreen("/p/p1/sync?rec=r1");
    await nudgeKey();
    expect(a.nudge).toHaveBeenCalledWith("p1", "r1", FRAME);
    expect(within(inspector()).getByText("Moved 1 frame later.")).toBeInTheDocument();
    await act(async () => resolve({ ...cam1Sync, nudge_s: FRAME }));
  });

  it("queues nudges strictly one at a time", async () => {
    const resolvers: ((r: SyncResult) => void)[] = [];
    a.nudge.mockImplementation(() => new Promise((r) => resolvers.push(r)));
    renderScreen("/p/p1/sync?rec=r1");
    await nudgeKey(true, true);
    await nudgeKey(true, true);
    expect(a.nudge).toHaveBeenCalledTimes(1);
    await act(async () => resolvers[0]({ ...cam1Sync, nudge_s: 0.01 }));
    await waitFor(() => expect(a.nudge).toHaveBeenCalledTimes(2));
    expect(a.nudge.mock.calls[1]).toEqual(["p1", "r1", 0.01]);
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r1: { ...cam1Sync, nudge_s: 0.02 } } }));
    await act(async () => resolvers[1]({ ...cam1Sync, nudge_s: 0.02 }));
    expect(await within(inspector()).findByText("Moved 20 ms later.")).toBeInTheDocument();
  });

  it("leaving Sync with nudges waiting: they are still sent, in one save after the one that is out", async () => {
    const resolvers: ((s: SyncResult) => void)[] = [];
    a.nudge.mockImplementation(() => new Promise((r) => resolvers.push(r)));
    const r = renderScreen("/p/p1/sync?rec=r1");
    for (let i = 0; i < 3; i++) await nudgeKey(true, true);
    expect(a.nudge).toHaveBeenCalledTimes(1);
    r.unmount();
    expect(a.nudge).toHaveBeenCalledTimes(1);
    await act(async () => resolvers[0]({ ...cam1Sync, nudge_s: 0.01 }));
    await waitFor(() => expect(a.nudge).toHaveBeenCalledTimes(2));
    expect(a.nudge.mock.calls.map((c) => c[2])).toEqual([0.01, 0.02]);
  });

  it("rolls back and offers Retry when a nudge fails", async () => {
    a.nudge.mockRejectedValueOnce(new ApiError(500, "boom", "The disk is full."));
    renderScreen("/p/p1/sync?rec=r1");
    await nudgeKey();
    expect(await screen.findByText("Move didn't save. The disk is full.")).toBeInTheDocument();
    expect(within(inspector()).queryByText(/^Moved/)).toBeNull(); // rolled back
    a.nudge.mockResolvedValue({ ...cam1Sync, nudge_s: FRAME });
    await userEvent.click(within(inspector()).getByRole("button", { name: "Try again" }));
    expect(a.nudge).toHaveBeenLastCalledWith("p1", "r1", FRAME);
    await waitFor(() => expect(screen.queryByText("Move didn't save. The disk is full.")).not.toBeInTheDocument());
  });

  it("⌥→ nudges one frame and Reset my moves undoes the whole nudge", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r1: { ...cam1Sync, nudge_s: 2 * FRAME } } }));
    a.nudge.mockImplementation(async (_p, _r, d) => {
      const next = { ...cam1Sync, nudge_s: 2 * FRAME + d };
      a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r1: next } }));
      return next;
    });
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    await userEvent.keyboard("{Alt>}{ArrowRight}{/Alt}");
    expect(a.nudge).toHaveBeenCalledWith("p1", "r1", FRAME);
    expect(await within(inspector()).findByText("Moved 3 frames later.")).toBeInTheDocument();
    await recordingAction("Reset my moves");
    await waitFor(() => expect(a.nudge).toHaveBeenCalledTimes(2));
    expect(a.nudge.mock.calls[1][2]).toBeCloseTo(-3 * FRAME, 9);
  });

  it("⌥→ still nudges after clicking a Span option (the toggle doesn't swallow it)", async () => {
    a.nudge.mockResolvedValue({ ...cam1Sync, nudge_s: FRAME });
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    const zoom = screen.getByRole("radiogroup", { name: "Span" });
    const opt = within(zoom).getByRole("radio", { name: "1 s" });
    await userEvent.click(opt);
    expect(opt).toHaveAttribute("aria-checked", "true");
    await userEvent.keyboard("{Alt>}{ArrowRight}{/Alt}");
    await waitFor(() => expect(a.nudge).toHaveBeenCalledWith("p1", "r1", FRAME));
    expect(opt).toHaveAttribute("aria-checked", "true");
  });

  describe("undo of a move", () => {
    const undoKey = (redo = false) => fireEvent.keyDown(document.body, { code: "KeyZ", key: "z", metaKey: true, shiftKey: redo });
    /** the engine's own state: each nudge adds to what is stored */
    const engine = () => {
      const at: Record<string, number> = { r1: 0 };
      a.nudge.mockImplementation(async (_p, r, d) => ({ ...cam1Sync, nudge_s: (at[r] += d) }));
      a.getProject.mockImplementation(async () => set012({ sync: { ...set012().sync, r1: { ...cam1Sync, nudge_s: at.r1 } } }));
      return at;
    };
    const wait = (ms: number) => vi.spyOn(Date, "now").mockReturnValue(Date.now() + ms);

    it("⌘Z takes the last move back and ⇧⌘Z makes it again; a held key is one step", async () => {
      const at = engine();
      renderScreen("/p/p1/sync?rec=r1");
      await nudgeKey(true, true);
      wait(5000);
      await nudgeKey(false);
      await nudgeKey(false); // the same way, right after: one step with the one before
      await waitFor(() => expect(at.r1).toBeCloseTo(0.01 - 2 * FRAME, 9));
      undoKey();
      await waitFor(() => expect(at.r1).toBeCloseTo(0.01, 9));
      expect(screen.getByText("Undid: Move Cam 1.")).toBeInTheDocument();
      undoKey();
      await waitFor(() => expect(at.r1).toBeCloseTo(0, 9));
      undoKey(); // nothing left
      undoKey(true);
      await waitFor(() => expect(at.r1).toBeCloseTo(0.01, 9));
    });

    it("a move the engine didn't take is left out, and the one before it can still be undone", async () => {
      const at = engine();
      renderScreen("/p/p1/sync?rec=r1");
      await nudgeKey(true, true);
      await waitFor(() => expect(at.r1).toBeCloseTo(0.01, 9));
      wait(5000);
      a.nudge.mockRejectedValueOnce(new ApiError(500, "boom", "The disk is full."));
      await nudgeKey();
      await screen.findByText(/The disk is full/);
      undoKey();
      await waitFor(() => expect(screen.queryByText(/The disk is full/)).toBeNull());
      expect(at.r1).toBeCloseTo(0.01, 9);
      undoKey();
      await waitFor(() => expect(at.r1).toBeCloseTo(0, 9));
    });

    it("a new sync of the recording ends its steps", async () => {
      const at = engine();
      renderScreen("/p/p1/sync?rec=r1");
      await nudgeKey(true, true);
      await waitFor(() => expect(at.r1).toBeCloseTo(0.01, 9));
      a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r1: { ...cam1Sync, offset_s: cam1Sync.offset_s + 1 } } }));
      act(() => void window.dispatchEvent(new Event("focus")));
      await waitFor(() => expect(within(inspector()).queryByText(/^Moved/)).toBeNull());
      const sent = a.nudge.mock.calls.length;
      expect(undoKey()).toBe(true); // left to the browser: there is nothing to take back
      expect(a.nudge.mock.calls).toHaveLength(sent);
    });
  });

  it("⌥0 resets the nudge", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r1: { ...cam1Sync, nudge_s: 0.02 } } }));
    a.nudge.mockResolvedValue(cam1Sync);
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    await userEvent.keyboard("{Alt>}0{/Alt}");
    expect(a.nudge).toHaveBeenCalledWith("p1", "r1", -0.02);
  });

  it("accepts a needs-review sync", async () => {
    a.acceptSync.mockImplementation(async () => {
      a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r2: { ...cam2Sync, status: "ok" } } }));
      return { ...cam2Sync, status: "ok" };
    });
    renderScreen("/p/p1/sync?rec=r2");
    await userEvent.click(await screen.findByRole("button", { name: "Looks right" }));
    expect(a.acceptSync).toHaveBeenCalledWith("p1", "r2");
    await waitFor(() => expect(within(rowOf("Cam 2")).getByText("In time")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Looks right" })).not.toBeInTheDocument();
  });

  it("with More tools open, Space plays both clips cut by the engine", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    const btn = await screen.findByRole("button", { name: PLAY });
    expect(inspector()).not.toHaveTextContent("left ear"); // no legend line under Play: its tooltip says which ear is which
    expect(screen.getByRole("button", { name: "Loop" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.keyboard(" ");
    expect(btn).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(player.start).toHaveBeenCalled());
    const spec = (player.start.mock.calls[0] as unknown[])[0] as { masterUrl: string; cameraUrl: string; loop: boolean };
    const q = (u: string) => new URL(u, "http://x").searchParams;
    const masterT = -64.68 + 130 * (1 - 17.8e-6);
    expect(spec.masterUrl).toMatch(/^\/api\/projects\/p1\/audio\?/);
    expect(q(spec.masterUrl).get("source")).toBe("master");
    expect(Number(q(spec.masterUrl).get("start"))).toBeCloseTo(masterT - 2, 5);
    expect(Number(q(spec.masterUrl).get("end"))).toBeCloseTo(masterT + 2, 5);
    expect(q(spec.cameraUrl).get("source")).toBe("r1");
    expect(Number(q(spec.cameraUrl).get("start"))).toBeCloseTo(128, 3);
    expect(spec.loop).toBe(true);
    await userEvent.keyboard(" ");
    expect(btn).toHaveAttribute("aria-pressed", "false");
    expect(player.stop).toHaveBeenCalled();
  });

  it("plays the clip again only while the sound is the same: other channels or other music are fetched", async () => {
    const heard = async (change: (p: Project) => Project) => {
      a.getProject.mockResolvedValue(change(set012()));
      const view = renderScreen("/p/p1/sync?rec=r1");
      await ready();
      await screen.findByRole("button", { name: PLAY });
      await userEvent.keyboard(" ");
      await waitFor(() => expect(player.start).toHaveBeenCalled());
      const { version } = (player.start.mock.calls.at(-1) as unknown[])[0] as { version: string };
      view.unmount();
      player.start.mockClear();
      return version;
    };
    const first = await heard((p) => p);
    expect(await heard((p) => p)).toBe(first);
    const channels = await heard((p) => ({ ...p, cameras: p.cameras.map((c) => ({ ...c, recordings: c.recordings.map((r) => ({ ...r, audio_pair: 2 })) })) }));
    const music = await heard((p) => ({ ...p, master_audio: { ...p.master_audio!, path: "/other.wav" } }));
    expect(new Set([first, channels, music]).size).toBe(3);
  });

  it("Space after a ⌥→ nudge auditions, it does not nudge again", async () => {
    a.nudge.mockImplementation(async (_p, _r, d) => ({ ...cam1Sync, nudge_s: d }));
    renderScreen("/p/p1/sync?rec=r1");
    await nudgeKey();
    await userEvent.keyboard(" ");
    expect(a.nudge).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Stop" })).toHaveAttribute("aria-pressed", "true");
  });

  it("dragging the camera's line on the waveform sends one nudge, on release", async () => {
    a.nudge.mockImplementation(async (_p, _r, d) => ({ ...cam1Sync, nudge_s: d }));
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    const wave = inspector().querySelector(".waveform.draggable") as HTMLElement;
    expect(wave).not.toBeNull();
    // 400 px across the 4 s window: 1 px is 10 ms
    Object.defineProperty(wave, "clientWidth", { configurable: true, value: 400 });
    fireEvent.pointerDown(wave, { button: 0, clientX: 100, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 103, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 105, pointerId: 1 });
    expect(wave).toHaveTextContent("+50 ms later");
    expect(a.nudge).not.toHaveBeenCalled();
    fireEvent.pointerUp(window, { clientX: 105, pointerId: 1 });
    expect(a.nudge).toHaveBeenCalledTimes(1);
    expect(a.nudge.mock.calls[0][2]).toBeCloseTo(0.05, 6);
    expect(wave).not.toHaveTextContent("ms later");
    await quiet();
  });

  it("Space with focus on the check points auditions", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    const list = screen.getByRole("listbox", { name: "Check points" });
    await userEvent.click(within(list).getAllByRole("option")[0]);
    await userEvent.keyboard(" ");
    expect(screen.getByRole("button", { name: "Stop" })).toHaveAttribute("aria-pressed", "true");
  });

  it("no legend line under Play, with or without a camera clip", async () => {
    a.getProject.mockResolvedValue(
      set012({ cameras: [cam("Cam 1", [rec("r1", { files: ["/Volumes/T7/012/GX010021.MP4"], duration_s: 1491, proxy_path: null })], "c1")], sync: { r1: cam1Sync } }),
    );
    renderScreen("/p/p1/sync?rec=r1");
    expect(await screen.findByRole("button", { name: PLAY })).toBeInTheDocument();
    expect(inspector()).not.toHaveTextContent("left ear");
  });

  it("disables audition with the reason when the master is offline", async () => {
    a.getProject.mockResolvedValue(set012({ master_offline: true }));
    renderScreen("/p/p1/sync?rec=r1");
    expect(await screen.findByRole("button", { name: PLAY })).toBeDisabled();
    expect(within(inspector()).getByText("The music is offline")).toBeInTheDocument();
  });
});

describe("Sync: line up a camera with no audio", () => {
  beforeEach(() => {
    a.getProject.mockResolvedValue(longMaster(set012()));
  });
  const lineUp = () => screen.getByRole("button", { name: "These line up" });
  const camBar = () => within(inspector()).getByRole("slider", { name: "Camera time" });
  const masterBar = () => within(inspector()).getByRole("slider", { name: "Music time" });
  const caption = () => inspector().querySelector(".proxy-frame figcaption")?.textContent ?? "";
  const linedUpR3 = () =>
    a.setManualOffset.mockImplementation(async (_p, _r, offset) => {
      a.getProject.mockResolvedValue(longMaster(set012({ sync: { ...set012().sync, r3: { ...sync("manual", 1), offset_s: offset } } })));
      return { ...sync("manual", 1), offset_s: offset };
    });

  it("asks for one moment you can see and hear, in two steps, with nothing to listen to or accept", async () => {
    renderScreen();
    await screen.findByRole("slider", { name: "Camera time" });
    expect(inspector()).toHaveTextContent("Find one moment you can see and hear: a clap, a drop.");
    // the steps read "1 · Camera" / "2 · Master"; screen readers still hear the full step
    expect(inspector()).toHaveTextContent(/step this camera to the moment/i);
    expect(inspector()).toHaveTextContent(/move the music to where you hear it/i);
    expect(within(inspector()).getByLabelText("Cam 3 picture")).toBeInTheDocument();
    expect(camBar()).toBeInTheDocument();
    expect(masterBar()).toBeInTheDocument();
    expect(within(inspector()).getByRole("button", { name: "Play from here" })).toBeInTheDocument();
    expect(within(inspector()).queryByRole("button", { name: /Looks right/ })).toBeNull();
    expect(within(inspector()).queryByRole("button", { name: "Back" })).toBeNull();
    expect(lineUp()).toHaveClass("primary");
    onePrimary();
  });

  it("'These line up' waits until the camera or the music has moved (one may be on the moment already), and says so", async () => {
    renderScreen();
    await screen.findByRole("slider", { name: "Camera time" });
    expect(lineUp()).toBeDisabled();
    expect(within(inspector()).getByText("Find the same moment in both first.")).toBeInTheDocument();
    camBar().focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(lineUp()).toBeEnabled();
    expect(within(inspector()).queryByText("Find the same moment in both first.")).toBeNull();
    await userEvent.keyboard("{ArrowLeft}");
    masterBar().focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(lineUp()).toBeEnabled();
    expect(within(inspector()).queryByText("Find the same moment in both first.")).toBeNull();
  });

  it("the camera scrub moves the picture: ← → step one frame", async () => {
    renderScreen();
    await screen.findByRole("slider", { name: "Camera time" });
    expect(caption()).toMatch(/^Camera 10:00\.000/);
    camBar().focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(caption()).toMatch(/^Camera 10:00\.033/);
    await userEvent.keyboard("{ArrowRight}");
    expect(caption()).toMatch(/^Camera 10:00\.067/);
    await userEvent.keyboard("{ArrowLeft}");
    expect(caption()).toMatch(/^Camera 10:00\.033/);
    await userEvent.keyboard("{ArrowLeft}");
    expect(caption()).toMatch(/^Camera 10:00\.000/);
  });

  it("'These line up' saves master minus camera, says where the camera will start, then 'Lined up.' and Next to review", async () => {
    linedUpR3();
    renderScreen();
    await screen.findByRole("slider", { name: "Camera time" });
    masterBar().focus();
    await userEvent.keyboard("{PageUp}{PageUp}{PageUp}{PageUp}{PageUp}{PageUp}{PageUp}");
    expect(within(inspector()).getByText(/^Music 10:07\.000/)).toBeInTheDocument();
    camBar().focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(within(inspector()).getByText("The camera will start 7.0 s after the music.")).toBeInTheDocument();
    await userEvent.click(lineUp());
    expect(a.setManualOffset).toHaveBeenCalledWith("p1", "r3", expect.closeTo(7 - FRAME, 6));
    expect(await within(inspector()).findByText("Lined up.")).toBeInTheDocument();
    expect(within(inspector()).getByRole("button", { name: "Next: check Cam 2" })).toHaveClass("primary");
    onePrimary();
    expect(within(inspector()).queryByRole("button", { name: "These line up" })).toBeNull();
  });

  it("the master before the camera's moment: the camera started before the master", async () => {
    a.setManualOffset.mockResolvedValue({ ...sync("manual", 1), offset_s: -7 });
    renderScreen();
    await screen.findByRole("slider", { name: "Camera time" });
    masterBar().focus();
    await userEvent.keyboard("{PageDown}{PageDown}");
    camBar().focus();
    await userEvent.keyboard("{PageUp}{PageUp}{PageUp}{PageUp}{PageUp}");
    expect(within(inspector()).getByText("The camera will start 7.0 s before the music.")).toBeInTheDocument();
    await userEvent.click(lineUp());
    expect(a.setManualOffset).toHaveBeenCalledWith("p1", "r3", expect.closeTo(-7, 6));
  });

  it("a failed save says so and keeps the flow", async () => {
    a.setManualOffset.mockRejectedValue(new ApiError(500, "boom", "boom"));
    renderScreen();
    await screen.findByRole("slider", { name: "Camera time" });
    camBar().focus();
    await userEvent.keyboard("{ArrowRight}");
    masterBar().focus();
    await userEvent.keyboard("{ArrowRight}");
    await userEvent.click(lineUp());
    expect(await within(inspector()).findByRole("alert")).toHaveTextContent(/Couldn't save/);
    expect(lineUp()).toBeEnabled();
  });

  it("'Play from here' plays the master at the master time", async () => {
    renderScreen();
    await userEvent.click(await screen.findByRole("button", { name: "Play from here" }));
    expect(player.start).toHaveBeenCalled();
    expect(within(inspector()).getByRole("button", { name: "Stop" })).toBeInTheDocument();
  });

  it("'Type the start time instead' holds the typed field, which validates and saves", async () => {
    linedUpR3();
    renderScreen();
    const toggle = await screen.findByRole("button", { name: /Type the start time instead/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(toggle);
    const input = screen.getByLabelText("Start time (where the recording starts in the music)");
    expect(within(inspector()).getByText("Negative if it started before the music.")).toBeInTheDocument();
    await userEvent.type(input, "7.25.1");
    await userEvent.tab();
    expect(screen.getByText("Use minutes and seconds, like -0:07.3")).toBeInTheDocument();
    expect(input).toHaveAccessibleDescription(/Use minutes and seconds/);
    await userEvent.clear(input);
    await userEvent.type(input, "-0:07.2");
    await userEvent.click(screen.getByRole("button", { name: "Set start time" }));
    expect(a.setManualOffset).toHaveBeenCalledWith("p1", "r3", -7.2);
    await waitFor(() => expect(within(rowOf("Cam 3")).getByText("In time")).toBeInTheDocument());
    expect(within(inspector()).getByText("Lined up.")).toBeInTheDocument();
  });

  it("M opens the typed field with focus", async () => {
    renderScreen();
    await screen.findByRole("slider", { name: "Camera time" });
    expect(screen.queryByLabelText("Start time (where the recording starts in the music)")).not.toBeVisible();
    await userEvent.keyboard("m");
    expect(screen.getByLabelText("Start time (where the recording starts in the music)")).toHaveFocus();
  });

  it("on a camera with audio, M shows the same flow in place of listening, Accept hidden; Back to listening returns", async () => {
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("button", { name: PLAY });
    expect(screen.queryByRole("slider", { name: "Camera time" })).toBeNull();
    await userEvent.keyboard("m");
    expect(screen.getByLabelText("Start time (where the recording starts in the music)")).toHaveFocus();
    expect(camBar()).toBeInTheDocument();
    expect(within(inspector()).queryByRole("button", { name: /Looks right/ })).toBeNull();
    expect(within(inspector()).queryByRole("button", { name: PLAY })).toBeNull();
    expect(lineUp()).toHaveClass("primary");
    onePrimary();
    await userEvent.click(within(inspector()).getByRole("button", { name: "Back" }));
    expect(within(inspector()).getByRole("button", { name: /Looks right/ })).toBeInTheDocument();
    expect(screen.queryByRole("slider", { name: "Camera time" })).toBeNull();
  });

  it("with the flow open, ⇧↵ does not accept the fit behind it and ⌥→ does not nudge; both say why", async () => {
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("button", { name: PLAY });
    await userEvent.keyboard("m");
    camBar().focus();
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(a.acceptSync).not.toHaveBeenCalled();
    expect(inspector()).toHaveTextContent("Go back first, then press Looks right.");
    await userEvent.keyboard("{Alt>}{ArrowRight}{/Alt}");
    expect(a.nudge).not.toHaveBeenCalled();
    expect(inspector()).toHaveTextContent("Moving is off while lining up by hand.");
    expect(camBar()).toBeInTheDocument();
  });

  it("on a camera that must be lined up, ⇧↵ says there is nothing to accept (no listening to go back to)", async () => {
    renderScreen();
    const bar = await screen.findByRole("slider", { name: "Camera time" });
    bar.focus();
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(a.acceptSync).not.toHaveBeenCalled();
    expect(inspector()).toHaveTextContent("Press These line up when both are on the same moment.");
    expect(inspector()).not.toHaveTextContent("Go back first, then press Looks right.");
  });

  it("Esc leaves lining up by hand, as its Back does", async () => {
    renderScreen("/p/p1/sync?rec=r2");
    await ready();
    await recordingAction("Line up by hand");
    expect(within(inspector()).getByRole("button", { name: "These line up" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(within(inspector()).queryByRole("button", { name: "These line up" })).toBeNull();
  });

  it("'Play from here' plays the master only while lining up a camera that has audio", async () => {
    renderScreen("/p/p1/sync?rec=r2");
    await ready();
    await recordingAction("Line up by hand");
    await userEvent.click(within(inspector()).getByRole("button", { name: "Play from here" }));
    await waitFor(() => expect(player.start).toHaveBeenCalled());
    const spec = (player.start.mock.calls[0] as unknown[])[0] as { masterUrl: string | null; cameraUrl: string | null };
    expect(spec.masterUrl).toBeTruthy();
    expect(spec.cameraUrl).toBeNull();
  });

  it("'Play from here' says why it is off", async () => {
    a.getProject.mockResolvedValue(longMaster(set012({ master_offline: true })));
    renderScreen();
    expect(await screen.findByRole("button", { name: "Play from here" })).toBeDisabled();
    expect(within(inspector()).getByText("The music is offline")).toBeInTheDocument();
  });

  it("a silent camera already lined up, reopened with M, offers Close (not Back to listening)", async () => {
    const p = longMaster(set012({ sync: { ...set012().sync, r3: { ...sync("manual", 1), offset_s: -7 } } }));
    p.cameras[2].recordings[0].media = [{ ...p.cameras[2].recordings[0].media[0], has_audio: false }];
    a.getProject.mockResolvedValue(p);
    renderScreen("/p/p1/sync?rec=r3");
    await screen.findByRole("button", { name: PLAY });
    await userEvent.keyboard("m");
    expect(within(inspector()).queryByRole("button", { name: "Back" })).toBeNull();
    within(inspector()).getByRole("slider", { name: "Camera time" }).focus();
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(inspector()).toHaveTextContent("Press These line up when both are on the same moment.");
    expect(a.acceptSync).not.toHaveBeenCalled();
    await userEvent.click(within(inspector()).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("slider", { name: "Camera time" })).toBeNull();
  });

  it("the camera time starts on the recording even when the spot maps past its end", async () => {
    const p = longMaster(set012());
    p.cameras[1].recordings[0].duration_s = 80; // its check point sits at 100 s into the recording
    a.getProject.mockResolvedValue(p);
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("button", { name: PLAY });
    await userEvent.keyboard("m");
    expect(camBar()).toHaveAttribute("aria-valuenow", "80");
  });

  it("while a sync runs, the scrubs don't move", async () => {
    a.projectJobs.mockResolvedValue([job("j1", { kind: "sync", target: "r3", status: "running" })]);
    renderScreen();
    await screen.findByRole("slider", { name: "Camera time" });
    const before = caption();
    camBar().focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(caption()).toBe(before);
    expect(camBar()).toHaveAttribute("aria-disabled", "true");
  });

  it("'Line up by hand' in Fine-tune opens the flow", async () => {
    renderScreen("/p/p1/sync?rec=r2");
    await ready();
    await recordingAction("Line up by hand");
    expect(camBar()).toBeInTheDocument();
    expect(within(inspector()).queryByRole("button", { name: /Looks right/ })).toBeNull();
  });
});

describe("Sync: the preview frame", () => {
  it("a preview that fails to load says so and Try again reloads it without changing the row", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("button", { name: PLAY });
    const video = within(inspector()).getByLabelText("Cam 1 picture") as HTMLVideoElement;
    const src = video.getAttribute("src");
    fireEvent.error(video);
    expect(within(inspector()).getByText("Couldn't load the preview.")).toBeInTheDocument();
    expect(within(inspector()).queryByLabelText("Cam 1 picture")).toBeNull();
    await userEvent.click(within(inspector()).getByRole("button", { name: "Try again" }));
    expect(within(inspector()).queryByText("Couldn't load the preview.")).toBeNull();
    const again = within(inspector()).getByLabelText("Cam 1 picture");
    expect(again).not.toBe(video);
    expect(again.getAttribute("src")).not.toBe(src);
    expect(again.getAttribute("src")).toContain(src!);
    expect(inspector()).toHaveAccessibleName("Check Cam 1");
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/sync?rec=r1");
  });

  it("before its preview is made, a recording is checked on its own files", async () => {
    const p = set012();
    p.cameras[0].recordings[0].proxy_path = null;
    a.getProject.mockResolvedValue(p);
    renderScreen("/p/p1/sync?rec=r1");
    expect(await screen.findByRole("button", { name: PLAY })).toBeEnabled();
    expect(within(inspector()).queryByText("No preview yet.")).toBeNull();
    await waitFor(() => expect([...inspector().querySelectorAll("video")].map((v) => v.getAttribute("src"))).toContain("/api/projects/p1/originals/r1/0"));
  });

  it("an original file that can't be played says so, and Try again opens it once more", async () => {
    const p = set012();
    p.cameras[0].recordings[0].proxy_path = null;
    a.getProject.mockResolvedValue(p);
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("button", { name: PLAY });
    const video = within(inspector()).getByLabelText("Cam 1 picture");
    fireEvent.error(video);
    expect(within(inspector()).getByText("Couldn't play the original file.")).toBeInTheDocument();
    await userEvent.click(within(inspector()).getByRole("button", { name: "Try again" }));
    expect(within(inspector()).queryByText("Couldn't play the original file.")).toBeNull();
    expect(within(inspector()).getByLabelText("Cam 1 picture")).not.toBe(video);
  });

  it("with no preview made yet, the slate says 'No preview yet.' (no 'proxy')", async () => {
    const p = set012();
    p.cameras[0].recordings[0].proxy_path = null;
    p.cameras[0].recordings[0].media[0].video_codec = "prores";
    a.getProject.mockResolvedValue(p);
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("button", { name: PLAY });
    expect(within(inspector()).getByText("No preview yet.")).toBeInTheDocument();
    expect(inspector()).not.toHaveTextContent(/proxy/i);
  });

  it("a listen that can't play says so in plain words", async () => {
    player.start.mockRejectedValue(new Error("decode"));
    renderScreen("/p/p1/sync?rec=r1");
    await userEvent.click(await screen.findByRole("button", { name: PLAY }));
    expect(await within(inspector()).findByText("Couldn't play this. Check that the music and this camera's drive are connected.")).toBeInTheDocument();
    expect(inspector()).not.toHaveTextContent(/proxy|audition/i);
  });
});

describe("Sync: header and next-step strip", () => {
  it("is titled Sync, with no count badges (the step bar carries the count)", async () => {
    renderScreen();
    await screen.findByRole("grid", { name: "Cameras" });
    expect(screen.getByRole("heading", { level: 1, name: "Sync" })).toBeInTheDocument();
    expect(strip().querySelector(".badge")).toBeNull();
  });

  it("while recordings need you, the strip says so and has no primary; Continue is a plain button with the soft gate", async () => {
    renderScreen();
    await screen.findByRole("grid", { name: "Cameras" });
    expect(strip()).toHaveTextContent("1 camera needs lining up, 1 needs a look");
    expect(strip()).toHaveTextContent("Play each one and check that the picture matches the music.");
    expect(strip().querySelector(".btn.primary")).toBeNull();
    const cont = screen.getByRole("button", { name: "Next: Drops" });
    expect(cont).toBeEnabled();
    expect(cont).toHaveClass("btn");
    expect(cont).not.toHaveClass("primary");
  });

  it("only listening left: 'N recordings need a look.'", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { r1: { ...cam1Sync, status: "needs_review" }, r2: cam2Sync, r3: sync("manual", 1) } }));
    renderScreen();
    await screen.findByRole("grid", { name: "Cameras" });
    expect(strip()).toHaveTextContent("2 cameras need a look");
  });

  it("while recordings are syncing, Continue is disabled with the visible reason; ⌘↵ does nothing", async () => {
    a.getProject.mockResolvedValue(allChecked());
    a.projectJobs.mockResolvedValue([job("j1", { kind: "sync", target: "r1", status: "running", progress: 0.4 })]);
    renderScreen();
    await screen.findByRole("grid", { name: "Cameras" });
    expect(strip()).toHaveTextContent("Lining up 1 camera with the music…");
    expect(strip()).toHaveTextContent("You can check the ones that are done.");
    const cont = screen.getByRole("button", { name: "Next: Drops" });
    expect(cont).toBeDisabled();
    expect(cont).toHaveAccessibleDescription("Waiting for sync");
    expect(cont.closest(".next-pill")).toHaveTextContent("Waiting for sync");
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/sync");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("with recordings never synced, Sync all is the strip's one primary and Continue is disabled with the reason", async () => {
    a.getProject.mockResolvedValue(set012({ sync: {} }));
    a.resync.mockResolvedValue([]);
    renderScreen();
    await screen.findByRole("grid", { name: "Cameras" });
    expect(strip()).toHaveTextContent("3 cameras not synced yet");
    expect(strip()).toHaveTextContent("Sync all to start.");
    const cont = screen.getByRole("button", { name: "Next: Drops" });
    expect(cont).toBeDisabled();
    expect(cont).toHaveAccessibleDescription("3 cameras not synced yet.");
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/sync");
    // no result yet: the header has no Sync all of its own
    expect(screen.queryByRole("button", { name: /Sync all again/ })).toBeNull();
    onePrimary();
    const all = within(strip()).getByRole("button", { name: "Sync all" });
    expect(all).toHaveClass("btn", "primary");
    await userEvent.click(all);
    expect(a.resync).toHaveBeenCalledWith("p1");
  });

  it("a running sync blocks Continue even while a recording needs a look; ⌘↵ does nothing", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { r1: cam1Sync, r2: cam2Sync, r3: { ...sync("manual", 1), offset_s: -7 } } }));
    a.projectJobs.mockResolvedValue([job("j1", { kind: "sync", target: "r1", status: "running", progress: 0.4 })]);
    renderScreen();
    await screen.findByRole("grid", { name: "Cameras" });
    expect(strip()).toHaveTextContent("1 camera needs a look");
    expect(strip()).toHaveTextContent("Syncing 1 camera…");
    const cont = screen.getByRole("button", { name: "Next: Drops" });
    expect(cont).toBeDisabled();
    expect(cont).toHaveAccessibleDescription("Waiting for sync");
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/sync");
  });

  it("a failed sync is counted as couldn't sync, not as a look", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { r1: cam1Sync, r2: cam2Sync, r3: { ...sync("manual", 1), offset_s: -7 } } }));
    a.projectJobs.mockResolvedValue([job("j1", { kind: "sync", target: "r1", status: "failed", error: "boom" })]);
    renderScreen();
    await screen.findByRole("grid", { name: "Cameras" });
    expect(strip()).toHaveTextContent("1 camera needs a look, 1 couldn't sync");
    expect(strip()).toHaveTextContent("Press Try again on the ones that couldn't sync. Play the others and check.");
    expect(screen.getByRole("button", { name: "Next: Drops" })).toBeEnabled();
  });

  it("a failed sync (no result) beside a never-synced one: the header offers Sync all", async () => {
    // r2's sync failed and left no result; r1 and r3 never synced
    a.projectJobs.mockResolvedValue([job("j1", { kind: "sync", target: "r2", status: "failed", error: "boom" })]);
    a.getProject.mockResolvedValue(set012({ sync: {} }));
    a.resync.mockResolvedValue([]);
    renderScreen();
    await screen.findByRole("grid", { name: "Cameras" });
    expect(strip()).toHaveTextContent("couldn't sync");
    const all = within(strip()).getByRole("button", { name: "Sync all" });
    expect(all).toBeEnabled();
    await userEvent.click(all);
    expect(a.resync).toHaveBeenCalledWith("p1");
  });

  it("a never-synced recording that is offline does not block: it goes through the soft gate", async () => {
    const p = set012({ sync: { r1: cam1Sync, r2: { ...cam2Sync, status: "ok" } } });
    p.cameras[2].recordings[0].offline = true;
    a.getProject.mockResolvedValue(p);
    renderScreen();
    await screen.findByRole("grid", { name: "Cameras" });
    expect(strip()).toHaveTextContent("1 camera can't sync");
    const cont = screen.getByRole("button", { name: "Next: Drops" });
    expect(cont).toBeEnabled();
    // nothing left to listen to: the strip's Continue is the one accent, and still goes through the soft gate
    expect(cont).toHaveClass("primary");
    onePrimary();
    await userEvent.click(cont);
    const dialog = screen.getByRole("dialog", { name: /still needs? you$/ });
    expect(dialog).toHaveAccessibleName("1 camera still needs you");
    expect(dialog).toHaveTextContent("Cam 3 · offline");
    await userEvent.click(within(dialog).getByRole("button", { name: "Continue" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/drops");
  });

  it("when all are checked, Next: Drops is the one primary and goes to Drops", async () => {
    a.getProject.mockResolvedValue(allChecked());
    renderScreen();
    await screen.findByRole("grid", { name: "Cameras" });
    expect(strip()).toHaveTextContent("All 3 cameras are in time with the music");
    expect(strip()).toHaveTextContent("Next, check where the drops land.");
    onePrimary();
    const cont = screen.getByRole("button", { name: "Next: Drops" });
    expect(cont).toHaveClass("primary");
    await userEvent.click(cont);
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/drops");
  });

  it("re-run asks first when nudges or set-by-hand offsets exist", async () => {
    a.getProject.mockResolvedValue(
      set012({ sync: { r1: { ...cam1Sync, nudge_s: FRAME }, r2: cam2Sync, r3: { ...sync("manual", 1), offset_s: -7 } } }),
    );
    a.resync.mockResolvedValue([job("j1", { kind: "sync", target: "r1", status: "queued" })]);
    renderScreen();
    await userEvent.click(await syncAllAgain());
    const dialog = screen.getByRole("dialog", { name: "Sync all again?" });
    expect(dialog).toHaveTextContent("2 recordings1 recording's moves replaced1 start time set by hand kept");
    await userEvent.click(within(dialog).getByRole("button", { name: "Sync all again" }));
    expect(a.resync).toHaveBeenCalledWith("p1");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("re-runs straight away when nothing would be replaced", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { r1: cam1Sync, r2: cam2Sync, r3: sync("manual_required", 0) } }));
    a.resync.mockResolvedValue([]);
    renderScreen();
    await userEvent.click(await syncAllAgain());
    expect(a.resync).toHaveBeenCalledWith("p1");
  });

  it("a re-run never moves a card: the list stays in camera order", async () => {
    a.resync.mockResolvedValue([job("j1", { kind: "sync", target: "r1", status: "queued" })]);
    a.getProject.mockResolvedValue(set012({ sync: { r1: cam1Sync, r2: cam2Sync, r3: sync("manual_required", 0) } }));
    renderScreen();
    await userEvent.click(await syncAllAgain());
    // r1 now needs review: its card stays where the set's order puts it, while the job runs and after
    a.getProject.mockResolvedValue(set012({ sync: { r1: { ...cam1Sync, status: "needs_review", confidence: 0.3 }, r2: cam2Sync, r3: sync("manual_required", 0) } }));
    await act(async () => emit({ type: "job", job: job("j1", { kind: "sync", target: "r1", status: "running" }) }));
    expect(within(rows()[0]).getByText("Cam 1")).toBeInTheDocument();
    a.projectJobs.mockResolvedValue([job("j1", { kind: "sync", target: "r1", status: "done", progress: 1 })]);
    await act(async () => emit({ type: "job", job: job("j1", { kind: "sync", target: "r1", status: "done", progress: 1 }) }));
    await waitFor(() => expect(within(rows()[0]).getByText("Not sure about this one")).toBeInTheDocument());
    expect(within(rows()[0]).getByText("Cam 1")).toBeInTheDocument();
  });

  it("Continue is a soft gate listing what each recording still needs, one short line each; Check them is the safe default", async () => {
    renderScreen();
    await userEvent.click(await screen.findByRole("button", { name: "Next: Drops" }));
    const dialog = screen.getByRole("dialog", { name: /still needs? you$/ });
    expect(dialog).toHaveAccessibleName("2 cameras still need you");
    expect(dialog).toHaveTextContent("Cam 2 · needs a lookCam 3 · needs lining up");
    expect(dialog).not.toHaveTextContent(/review/i);
    expect(within(dialog).getByRole("button", { name: "Check them" })).toHaveFocus();
    await userEvent.click(within(dialog).getByRole("button", { name: "Continue" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/drops");
  });

  it("the gate says 'Check it' when one recording is left", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { ...allChecked().sync, r2: { ...cam2Sync } } }));
    renderScreen();
    await userEvent.click(await screen.findByRole("button", { name: "Next: Drops" }));
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Check it" })).toHaveFocus();
  });

  it("⇧↵ does what Looks right does on a camera that is already in time: closes the fix", async () => {
    a.getProject.mockResolvedValue(allChecked());
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    act(() => within(inspector()).getByRole("button", { name: "Looks right" }).focus());
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(screen.queryByRole("button", { name: "Looks right" })).toBeNull();
  });

  it("⌘↵ opens the same soft gate while recordings need you; Check them goes to the first one", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("grid", { name: "Cameras" });
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    const dialog = screen.getByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Check them" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/sync");
    // the first in the list that needs you
    expect(rowOf("Cam 2")).toHaveAttribute("aria-selected", "true");
  });

  it("Continue goes straight on when everything is synced", async () => {
    a.getProject.mockResolvedValue(allChecked());
    renderScreen();
    expect(await screen.findByText("All 3 cameras are in time with the music")).toBeInTheDocument();
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/drops");
  });
});

describe("Sync review: review fixes", () => {
  it("jumps to first, middle, last and outliers by key and by button, and dims visited points", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    const list = screen.getByRole("listbox", { name: "Check points" });
    const sel = () => within(list).getAllByRole("option").findIndex((o) => o.getAttribute("aria-selected") === "true");
    await userEvent.keyboard("{Shift>}]{/Shift}");
    expect(sel()).toBe(3);
    expect(within(list).getAllByRole("option")[1]).toHaveAccessibleName(/, listened$/);
    expect(within(list).getAllByRole("option")[0]).not.toHaveAccessibleName(/listened/);
    await userEvent.keyboard("{Shift>}[[{/Shift}");
    expect(sel()).toBe(0);
    await userEvent.keyboard("{Alt>}]{/Alt}");
    expect(sel()).toBe(2);
    await userEvent.click(screen.getByRole("button", { name: "End" }));
    expect(sel()).toBe(3);
    await userEvent.click(screen.getByRole("button", { name: "Middle" }));
    expect(sel()).toBe(2);
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(sel()).toBe(0);
  });

  it("applies the default check point when a result lands for the selected row", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { r2: cam2Sync, r3: sync("manual_required", 0) } }));
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("grid", { name: "Cameras" });
    expect(screen.queryByRole("listbox", { name: "Check points", hidden: true })).not.toBeInTheDocument();
    a.getProject.mockResolvedValue(set012());
    await act(async () => emit({ type: "project_changed", project_id: "p1" }));
    await ready();
    const list = screen.getByRole("listbox", { name: "Check points" });
    expect(within(list).getAllByRole("option")[1]).toHaveAttribute("aria-selected", "true");
  });

  it("keeps the numbers in Details: how sure, drift, spots checked, the offset", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("button", { name: PLAY });
    expect(mainText()).not.toMatch(/confidence|ppm|How sure|%/);
    await ready();
    // drift and spots are one footer line; every number is in its tooltip and for screen readers
    const foot = inspector().querySelector(".sync-foot")!;
    expect(foot).toHaveTextContent("Slips about 1 frame by the end · 3 of 4 spots agree");
    expect(foot.getAttribute("title")).toMatch(/In numbers: Start −0:01:04\.680/);
    const dl = within(inspector()).getByLabelText("The numbers");
    expect(dl).toHaveTextContent("How sure97%");
    expect(dl).toHaveTextContent("SlipAbout 1 frame over the whole recording");
    expect(dl).toHaveTextContent("Spots checked3 of 4");
    // the unicode minus, as everywhere else on the screen
    expect(dl).toHaveTextContent(/In numbersStart −0:01:04\.680 · moved 0 ms/);
    expect(dl).toHaveTextContent(/Listening span.*\(music\)/);
    expect(dl).not.toHaveTextContent(/Window|-0:/);
  });

  it("⇧↵ accepts only with focus in the inspector, then offers Undo", async () => {
    const accepted: SyncResult = { ...cam2Sync, status: "ok", pre_accept: { status: "needs_review", accepted_overlaps: [] } };
    a.acceptSync.mockImplementation(async () => {
      a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r2: accepted } }));
      return accepted;
    });
    a.unacceptSync.mockResolvedValue(cam2Sync);
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("button", { name: "Looks right" });
    rowOf("Cam 2").focus();
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(a.acceptSync).not.toHaveBeenCalled();
    screen.getByRole("button", { name: "Looks right" }).focus();
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(a.acceptSync).toHaveBeenCalledWith("p1", "r2");
    expect(await screen.findByText("You said this looks right.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(a.unacceptSync).toHaveBeenCalledWith("p1", "r2");
    expect(a.resyncOne).not.toHaveBeenCalled();
  });

  it("Accept waits for queued nudges", async () => {
    a.nudge.mockImplementation(() => new Promise(() => {}));
    renderScreen("/p/p1/sync?rec=r2");
    await nudgeKey();
    expect(screen.getByRole("button", { name: "Looks right" })).toBeDisabled();
  });

  it("after a failed nudge, Dismiss keeps the confirmed offset and refetches", async () => {
    a.nudge.mockResolvedValueOnce({ ...cam1Sync, nudge_s: FRAME }).mockRejectedValueOnce(new ApiError(500, "boom", "The disk is full."));
    renderScreen("/p/p1/sync?rec=r1");
    await nudgeKey();
    await nudgeKey();
    expect(await screen.findByText("Move didn't save. The disk is full.")).toBeInTheDocument();
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r1: { ...cam1Sync, nudge_s: FRAME } } }));
    const calls = a.getProject.mock.calls.length;
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(within(inspector()).getByText("Moved 1 frame later.")).toBeInTheDocument();
    await waitFor(() => expect(a.getProject.mock.calls.length).toBeGreaterThan(calls));
    expect(within(inspector()).getByText("Moved 1 frame later.")).toBeInTheDocument();
  });

  it("moving the camera and the master saves nothing until 'These line up'", async () => {
    a.getProject.mockResolvedValue(longMaster(set012()));
    renderScreen();
    const camera = await screen.findByRole("slider", { name: "Camera time" });
    camera.focus();
    await userEvent.keyboard("{ArrowRight}");
    const master = within(inspector()).getByRole("slider", { name: "Music time" });
    master.focus();
    await userEvent.keyboard("{PageUp}");
    expect(within(inspector()).getByText(/^Music 10:01\.000/)).toBeInTheDocument();
    expect(a.setManualOffset).not.toHaveBeenCalled();
  });

  it("'These line up' over the engine's fit asks in plain words, naming the camera and where it will start", async () => {
    a.getProject.mockResolvedValue(longMaster(set012()));
    a.setManualOffset.mockResolvedValue({ ...sync("manual", 1), offset_s: 7 });
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    await recordingAction("Line up by hand");
    const master = within(inspector()).getByRole("slider", { name: "Music time" });
    master.focus();
    await userEvent.keyboard("{PageUp}{PageUp}{PageUp}{PageUp}{PageUp}{PageUp}{PageUp}");
    const camera = within(inspector()).getByRole("slider", { name: "Camera time" });
    camera.focus();
    await userEvent.keyboard("{ArrowRight}{ArrowLeft}");
    await userEvent.click(within(inspector()).getByRole("button", { name: "These line up" }));
    const dialog = screen.getByRole("dialog", { name: "Line up Cam 1 by hand?" });
    expect(dialog).toHaveTextContent(/The camera will start .* the music\. This replaces BoothSync's sync for this recording\. Sync it again to get that back\./);
    expect(dialog).not.toHaveTextContent(/\d:\d\d:\d\d\.\d{3}|offset/i);
    expect(a.setManualOffset).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Line up by hand" }));
    expect(a.setManualOffset).toHaveBeenCalledWith("p1", "r1", expect.any(Number));
  });

  it("asks before a hand-set offset replaces the engine's fit", async () => {
    a.setManualOffset.mockResolvedValue({ ...sync("manual", 1), offset_s: -64 });
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    await userEvent.keyboard("m");
    const input = screen.getByLabelText("Start time (where the recording starts in the music)");
    await userEvent.clear(input);
    await userEvent.type(input, "-0:01:04.000");
    await userEvent.click(screen.getByRole("button", { name: "Set start time" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("This replaces BoothSync's sync for this recording. Sync it again to get that back.");
    expect(a.setManualOffset).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Set start time" }));
    expect(a.setManualOffset).toHaveBeenCalledWith("p1", "r1", -64);
  });

  it("says why Sync all again is disabled", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { r1: sync("manual", 1), r2: sync("manual", 1), r3: sync("manual", 1) } }));
    renderScreen();
    const item = await syncAllAgain();
    expect(item).toBeDisabled();
    expect(item).toHaveAccessibleDescription("Nothing to sync: every recording is set by hand.");
  });

  it("keeps Sync all again off while the master is offline, and says why", async () => {
    a.getProject.mockResolvedValue(set012({ master_offline: true, master_drive_away: true }));
    renderScreen();
    const item = await syncAllAgain();
    expect(item).toBeDisabled();
    expect(item).toHaveAccessibleDescription("The music is offline. Connect its drive.");
  });

  it("says the music or the camera's files were moved or deleted when their drive is there", async () => {
    const base = set012();
    a.getProject.mockResolvedValue(set012({ master_offline: true }));
    const { unmount } = renderScreen("/p/p1/sync?rec=r2");
    expect(await syncAllAgain()).toHaveAccessibleDescription("The music was moved or deleted.");
    unmount();
    a.getProject.mockResolvedValue(set012({ cameras: base.cameras.map((c) => ({ ...c, recordings: c.recordings.map((r) => (r.id === "r2" ? { ...r, offline: true, missing: r.files } : r)) })) }));
    renderScreen("/p/p1/sync?rec=r2");
    expect(await screen.findByRole("button", { name: "Try again automatically" })).toHaveAttribute("title", "This camera's files were moved or deleted.");
  });

  it("keeps Try again automatically off while the music or the camera is offline, and says why", async () => {
    a.getProject.mockResolvedValue(set012({ master_offline: true, master_drive_away: true }));
    const { unmount } = renderScreen("/p/p1/sync?rec=r2");
    let again = await screen.findByRole("button", { name: "Try again automatically" });
    expect(again).toBeDisabled();
    expect(again).toHaveAttribute("title", "The music is offline. Connect its drive.");
    unmount();

    const base = set012();
    a.getProject.mockResolvedValue(set012({ cameras: base.cameras.map((c) => ({ ...c, recordings: c.recordings.map((r) => (r.id === "r2" ? { ...r, offline: true } : r)) })) }));
    renderScreen("/p/p1/sync?rec=r2");
    again = await screen.findByRole("button", { name: "Try again automatically" });
    expect(again).toBeDisabled();
    expect(again).toHaveAttribute("title", "This camera's files are offline. Connect their drive.");
    expect(within(rowOf("Cam 2")).getByText("Offline")).toBeInTheDocument();
    expect(a.resyncOne).not.toHaveBeenCalled();
  });

  it("names the trace that failed and keeps the waveform", async () => {
    a.waveform.mockImplementation(async (_p, source) => {
      if (source === "master") return { peaks: [0, 0.5] };
      throw new ApiError(404, "not_found", "proxy not ready");
    });
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    await userEvent.keyboard("b");
    expect(await screen.findByText("Couldn't load the camera waveform.")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /waveforms/ })).toBeInTheDocument();
  });

  it("says when the camera is silent in the window", async () => {
    a.waveform.mockImplementation(async (_p, source) => ({ peaks: source === "master" ? [0, 0.5] : [0, 0] }));
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    await userEvent.keyboard("b");
    expect(await screen.findByText("No camera audio in this window")).toBeInTheDocument();
  });

  it("Starts includes the move, and the move buttons say which keys do it", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r1: { ...cam1Sync, offset_s: -64.68, nudge_s: 5 } } }));
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    expect(within(inspector()).getByText("Starts 1:00 before the music")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Picture is late" })).toHaveAttribute("title", expect.stringMatching(/earlier.*⌥←/));
    expect(screen.getByRole("button", { name: "Picture is early" })).toHaveAttribute("title", expect.stringMatching(/later.*⌥→/));
  });

  it("zooms the window with the segmented control and Z", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    const zoom = screen.getByRole("radiogroup", { name: "Span" });
    expect(within(zoom).getByRole("radio", { name: "4 s" })).toHaveAttribute("aria-checked", "true");
    a.getEnvelope.mockClear();
    await userEvent.keyboard("zz");
    expect(within(zoom).getByRole("radio", { name: "¼ s" })).toHaveAttribute("aria-checked", "true");
    const masterT = -64.68 + 130 * (1 - 17.8e-6);
    await waitFor(() => {
      const m = a.getEnvelope.mock.calls.filter((c) => c[1] === "master").pop()!; // Beats is the default view
      expect(m[2]).toBeCloseTo(masterT - 0.125, 6);
      expect(m[3]).toBeCloseTo(masterT + 0.125, 6);
    });
    await userEvent.keyboard("{Shift>}Z{/Shift}");
    expect(within(zoom).getByRole("radio", { name: "1 s" })).toHaveAttribute("aria-checked", "true");
    await userEvent.click(within(zoom).getByRole("radio", { name: "4 s" }));
    expect(within(zoom).getByRole("radio", { name: "4 s" })).toHaveAttribute("aria-checked", "true");
  });
});

describe("Sync review: review fixes, round 2", () => {
  it("lining up by hand keeps the view on the moment just marked", async () => {
    a.getProject.mockResolvedValue(longMaster(set012()));
    a.setManualOffset.mockImplementation(async () => {
      a.getProject.mockResolvedValue(longMaster(set012({ sync: { ...set012().sync, r3: { ...sync("manual", 1), offset_s: -7.25 } } })));
      return { ...sync("manual", 1), offset_s: -7.25 };
    });
    renderScreen();
    const master = await screen.findByRole("slider", { name: "Music time" });
    master.focus();
    await userEvent.keyboard("{PageUp}{PageUp}");
    const camera = within(inspector()).getByRole("slider", { name: "Camera time" });
    camera.focus();
    await userEvent.keyboard("{ArrowRight}");
    await userEvent.click(screen.getByRole("button", { name: "These line up" }));
    await waitFor(() => expect(within(rowOf("Cam 3")).getByText("In time")).toBeInTheDocument());
    await ready();
    expect(screen.getByText("0:10:00.000 – 0:10:04.000 (music)")).toBeInTheDocument();
  });

  it("Space on Try again or Next plays, and Enter presses them", async () => {
    a.getEnvelope.mockRejectedValue(new ApiError(422, "envelope_failed", "boom"));
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    const retry = await within(inspector()).findByRole("button", { name: "Try again" });
    retry.focus();
    await userEvent.keyboard(" ");
    expect(screen.getByRole("button", { name: "Stop" })).toHaveAttribute("aria-pressed", "true");
    const next = screen.getByRole("button", { name: "Next: Drops" });
    next.focus();
    await userEvent.keyboard(" ");
    expect(screen.getByRole("button", { name: PLAY })).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("dialog", { name: /still needs? you$/ })).toBeNull();
    await userEvent.keyboard("{Enter}");
    expect(screen.getByRole("dialog", { name: /still needs? you$/ })).toBeInTheDocument();
  });

  it("Space on a table row or a zoom button auditions, and the context is primed in the gesture", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    rowOf("Cam 1").focus();
    await userEvent.keyboard(" ");
    expect(screen.getByRole("button", { name: "Stop" })).toHaveAttribute("aria-pressed", "true");
    expect(player.prime).toHaveBeenCalledTimes(1);
    screen.getByRole("radio", { name: "1 s" }).focus();
    await userEvent.keyboard(" ");
    expect(screen.getByRole("button", { name: PLAY })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("radio", { name: "4 s" })).toHaveAttribute("aria-checked", "true");
  });
});

const warn = (short: string, detail: string, code: SyncReason["code"] = "low_agreement"): SyncReason => ({ code, short, detail, level: "warn" });
const info: SyncReason = { code: "placed_by_clock", short: "Placed by camera clock", detail: "Placed 12.0 s from Cam 2's other recordings.", level: "info" };

describe("Sync review: reasons", () => {
  const withReasons = (reasons: SyncReason[]) =>
    set012({ sync: { r1: cam1Sync, r2: { ...cam2Sync, reasons }, r3: sync("manual_required", 0) } });

  it("says the first warn reason beside the picture, with no engine detail", async () => {
    a.getProject.mockResolvedValue(withReasons([info, warn("Weak match", "Only 3 of 9 windows agree."), warn("Overlaps Cam 2 clip", "x", "overlaps_recording")]));
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("grid", { name: "Cameras" });
    expect(within(inspector()).getByText("Weak match")).toBeInTheDocument();
    expect(inspector().innerHTML).not.toContain("Only 3 of 9 windows agree.");
    expect(within(inspector()).queryByText("Overlaps Cam 2 clip")).toBeNull();
    expect(within(inspector()).queryByText("Placed by camera clock")).toBeNull();
  });

  it("lists every reason in the inspector; Why? reveals the detail", async () => {
    a.getProject.mockResolvedValue(withReasons([warn("Weak match", "Only 3 of 9 windows agree."), warn("Overlaps Cam 2 clip", "Overlaps GX010025 by 4 s.", "overlaps_recording")]));
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("grid", { name: "Cameras" });
    const insp = within(inspector());
    await ready();
    expect(insp.getByText("Weak match", { selector: ".reason-short" })).toBeVisible();
    expect(insp.getByText("Overlaps Cam 2 clip")).toBeVisible();
    expect(insp.queryByText("Only 3 of 9 windows agree.")).not.toBeVisible();
    await userEvent.click(insp.getAllByText("Why?")[0]);
    expect(insp.getByText("Only 3 of 9 windows agree.")).toBeVisible();
    // the numbers are there too, for screen readers
    expect(insp.getByLabelText("The numbers")).toHaveTextContent("How sure48%");
  });

  it("shows an info reason as a quiet note, not a warning", async () => {
    a.getProject.mockResolvedValue(withReasons([info]));
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("grid", { name: "Cameras" });
    await ready();
    // a note is no warning: it isn't listed as one, it's kept with the numbers (screen readers, the footer's tooltip)
    expect(within(inspector()).queryByRole("list", { name: "Why this needs a look" })).toBeNull();
    const note = within(inspector()).getByText("Placed by camera clock");
    expect(note.closest("dl")).toHaveAccessibleName("The numbers");
    expect(inspector().querySelector(".sync-foot")?.getAttribute("title")).toContain("Placed by camera clock");
    // the table row has no warning line for an info-only result
    expect(within(rowOf("Cam 2")).queryByText("Placed by camera clock")).toBeNull();
  });

  it("tells same-named files in one camera apart by folder, on its parts", async () => {
    a.getProject.mockResolvedValue(
      project({
        cameras: [
          cam("Cam 1", [rec("a", { files: ["/x/Card A/GX010024.MP4"] }), rec("b", { files: ["/x/Card B/GX010024.MP4"] })], "c1"),
          cam("Cam 2", [rec("c", { files: ["/x/Cam 2/GX010024.MP4"] })], "c2"),
        ],
        sync: { a: sync("ok"), b: sync("ok"), c: sync("ok") },
      }),
    );
    renderScreen("/p/p1/sync?rec=a");
    await screen.findByRole("grid", { name: "Cameras" });
    const titles = within(inspector()).getAllByRole("radio").map((r) => r.getAttribute("title"));
    expect(titles).toEqual([expect.stringContaining("Card A"), expect.stringContaining("Card B")]);
  });

  it("keeps two overlap reasons apart, each naming its camera and clip; a note stays with the numbers", async () => {
    const ov = (ref: string): SyncReason => ({ code: "overlaps_recording", short: "Overlaps another clip", detail: `Overlaps ${ref} by 4 s.`, level: "warn", ref_recording_id: ref });
    const p = set012();
    p.cameras[0].recordings.push(rec("r1b", { files: ["/Volumes/T7/012/Card B/GX010021.MP4"] }));
    p.cameras[0].recordings[0].files = ["/Volumes/T7/012/Card A/GX010021.MP4"];
    p.sync.r2 = { ...cam2Sync, reasons: [info, ov("r1"), ov("r1b")] };
    a.getProject.mockResolvedValue(p);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("grid", { name: "Cameras" });
    await ready();
    const list = within(inspector()).getByRole("list", { name: "Why this needs a look" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("Overlaps another clip · Cam 1 GX010021 (Card A)");
    expect(items[1]).toHaveTextContent("Overlaps another clip · Cam 1 GX010021 (Card B)");
    expect(within(inspector()).getByLabelText("The numbers")).toHaveTextContent("NotePlaced by camera clock");
    expect(within(items[0]).getByText("Why?")).toHaveAccessibleName("Why: Overlaps another clip · Cam 1 GX010021 (Card A)");
    expect(within(items[1]).getByText("Why?")).toHaveAccessibleName("Why: Overlaps another clip · Cam 1 GX010021 (Card B)");
    expect(err.mock.calls.flat().join(" ")).not.toMatch(/same key/);
    err.mockRestore();
  });

  it("a fine row stays quiet: no old doubt", async () => {
    const p = set012();
    p.sync.r1 = { ...cam1Sync, reasons: [warn("Old doubt", "d")] };
    a.getProject.mockResolvedValue(p);
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("grid", { name: "Cameras" });
    expect(screen.queryByText("Old doubt")).toBeNull();
    expect(within(rowOf("Cam 1")).getByText("In time")).toBeInTheDocument();
  });

  it("says 'Checked by you' in the inspector after a decision, with no warning styling", async () => {
    const p = set012();
    p.sync.r1 = { ...cam1Sync, decision_rev: 1, reasons: [warn("Weak match", "Only 3 of 9.")] };
    a.getProject.mockResolvedValue(p);
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("grid", { name: "Cameras" });
    await ready();
    const insp = within(inspector());
    expect(inspector().querySelector(".sync-foot")).toHaveTextContent(/^Checked by you/);
    // the old doubt is kept quietly with the numbers, not as a warning
    expect(insp.queryByRole("list", { name: "Why this needs a look" })).toBeNull();
    expect(insp.getByText("Weak match").closest("dl")).toHaveAccessibleName("The numbers");
    expect(within(rowOf("Cam 1")).queryByText("Weak match")).toBeNull();
  });
});


describe("Sync review: beats view", () => {
  const modes = () => screen.getByRole("radiogroup", { name: "Show" });
  const checked = () => within(modes()).getByRole("radio", { checked: true }).textContent;
  const zoomTo = (name: string) => userEvent.click(within(screen.getByRole("radiogroup", { name: "Span" })).getByRole("radio", { name }));
  // the rest of this block starts from Waveform, picked earlier this session
  beforeEach(() => chooseWaveMode("waveform"));

  it("defaults to Beats at every span", async () => {
    resetWaveMode();
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    expect(checked()).toBe("Beats");
    expect(a.waveform).not.toHaveBeenCalled();
    await zoomTo("1 s");
    expect(checked()).toBe("Beats");
    await zoomTo("¼ s");
    expect(checked()).toBe("Beats");
    await zoomTo("4 s");
    expect(checked()).toBe("Beats");
  });

  it("keeps the chosen mode across zoom changes", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    await userEvent.click(within(modes()).getByRole("radio", { name: "Beats" }));
    expect(checked()).toBe("Beats");
    await zoomTo("1 s");
    await zoomTo("4 s");
    expect(checked()).toBe("Beats");
    await userEvent.click(within(modes()).getByRole("radio", { name: "Waveform" }));
    await zoomTo("¼ s");
    expect(checked()).toBe("Waveform");
  });

  it("toggles with B, not while typing", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    await userEvent.keyboard("b");
    expect(checked()).toBe("Beats");
    await userEvent.keyboard("b");
    expect(checked()).toBe("Waveform");
    await userEvent.keyboard("M"); // opens the manual offset field
    const input = await screen.findByLabelText(/start time/i, { selector: "input" });
    await userEvent.type(input, "b");
    await userEvent.click(within(inspector()).getByRole("button", { name: "Back" }));
    expect(checked()).toBe("Waveform");
  });

  it("fetches envelopes: master in master time, camera in recording time", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    await userEvent.click(within(modes()).getByRole("radio", { name: "Beats" }));
    const masterT = -64.68 + 130 * (1 - 17.8e-6);
    await waitFor(() => expect(a.getEnvelope).toHaveBeenCalledWith("p1", "r1", expect.any(Number), expect.any(Number), expect.any(Number)));
    const m = a.getEnvelope.mock.calls.find((c) => c[1] === "master")!;
    expect(m[2]).toBeCloseTo(masterT - 2, 6);
    expect(m[3]).toBeCloseTo(masterT + 2, 6);
    expect(m[4]).toBeLessThanOrEqual(4000);
    const c = a.getEnvelope.mock.calls.find((x) => x[1] === "r1")!;
    expect(c[2]).toBeCloseTo(128, 3);
    expect(c[3]).toBeCloseTo(132, 3);
    expect(screen.getByRole("img", { name: /Music and Cam 1 beats, 4 s around/ })).toBeInTheDocument();
  });

  it("maps the camera range through the nudged sync", async () => {
    const nudged = { ...cam1Sync, nudge_s: 2 * FRAME };
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r1: nudged } }));
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    await userEvent.click(within(modes()).getByRole("radio", { name: "Beats" }));
    await waitFor(() => expect(a.getEnvelope.mock.calls.some((c) => c[1] === "r1")).toBe(true));
    const m = a.getEnvelope.mock.calls.find((c) => c[1] === "master")!;
    const c = a.getEnvelope.mock.calls.find((x) => x[1] === "r1")!;
    expect(c[2]).toBeCloseTo(toRecording(nudged, m[2]), 4);
    expect(c[3]).toBeCloseTo(toRecording(nudged, m[3]), 4);
  });

  it("a nudge in beats moves only the camera trace: the master trace is not refetched or moved", async () => {
    const nudged = { ...cam1Sync, nudge_s: FRAME };
    a.nudge.mockImplementation(async () => {
      a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r1: nudged } }));
      return nudged;
    });
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    await userEvent.click(within(modes()).getByRole("radio", { name: "Beats" }));
    await waitFor(() => expect(a.getEnvelope.mock.calls.some((c) => c[1] === "r1")).toBe(true));
    const masterCalls = () => a.getEnvelope.mock.calls.filter((c) => c[1] === "master").map((c) => c.slice(2));
    const camCalls = () => a.getEnvelope.mock.calls.filter((c) => c[1] === "r1");
    const masterBefore = masterCalls();
    const camBefore = camCalls().at(-1)!;
    await nudgeKey();
    await waitFor(() => expect(camCalls().at(-1)![2]).not.toBe(camBefore[2]));
    expect(camCalls().at(-1)![2]).toBeCloseTo(camBefore[2] - FRAME, 3); // the camera range moved by the nudge
    expect(masterCalls()).toEqual(masterBefore); // the master was not refetched at another range
  });

  it("names the trace that failed in beats mode and retries", async () => {
    a.getEnvelope.mockImplementation(async (_p, source) => {
      if (source === "master") return { values: [0, 1], peak_abs: 0.1, full_peak_abs: 0.5 };
      throw new ApiError(404, "not_found", "proxy not ready");
    });
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    await userEvent.click(within(modes()).getByRole("radio", { name: "Beats" }));
    expect(await screen.findByText("Couldn't load the camera beats.")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /beats/ })).toBeInTheDocument();
    a.getEnvelope.mockResolvedValue({ values: [0, 1], peak_abs: 0.1, full_peak_abs: 0.5 });
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByText("Couldn't load the camera beats.")).not.toBeInTheDocument());
  });

  it("does not switch with Ctrl or Cmd held", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    await userEvent.keyboard("{Control>}b{/Control}{Meta>}b{/Meta}");
    expect(checked()).toBe("Waveform");
  });

  it("keeps the old trace on screen (dimmed) while the other view loads, and says so", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    await waitFor(() => expect(a.waveform).toHaveBeenCalled());
    a.getEnvelope.mockImplementation(() => new Promise(() => {}));
    await userEvent.keyboard("b");
    expect(checked()).toBe("Beats");
    const box = screen.getByRole("img", { name: /beats/ }).closest(".waveform")!;
    await waitFor(() => expect(box).toHaveClass("dim"));
    expect(screen.getByText("Beats view", { selector: '[aria-live], [aria-live] *' })).toBeInTheDocument();
  });

  it("says no camera audio when the camera's full-band peak is below the floor", async () => {
    a.getEnvelope.mockImplementation(async (_p, source) =>
      source === "master" ? { values: [0, 1], peak_abs: 0.1, full_peak_abs: 0.5 } : { values: [0, 0, 0], peak_abs: 0, full_peak_abs: 0.0004 },
    );
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    await userEvent.keyboard("b");
    expect(await screen.findByText("No camera audio in this window")).toBeInTheDocument();
  });

  it("never claims no camera audio from a weak kick band alone", async () => {
    // A mic with weak bass, or low gain: almost no kick-band onset, but real audio.
    a.getEnvelope.mockImplementation(async (_p, source) =>
      source === "master" ? { values: [0, 1], peak_abs: 0.1, full_peak_abs: 0.5 } : { values: [0.2, 1, 0.8], peak_abs: 0.0008, full_peak_abs: 0.02 },
    );
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    await userEvent.keyboard("b");
    await waitFor(() => expect(a.getEnvelope.mock.calls.some((c) => c[1] === "r1")).toBe(true));
    await waitFor(() => expect(screen.getByRole("img", { name: /beats/ }).closest(".waveform")).not.toHaveClass("dim"));
    expect(screen.queryByText("No camera audio in this window")).not.toBeInTheDocument();
  });
});

describe("Sync: tour", () => {
  beforeEach(() => localStorage.removeItem("boothsync:tour:sync"));

  it("opens on a first visit when the selected camera can be played; Skip tour remembers it", async () => {
    renderScreen("/p/p1/sync?rec=r2");
    const card = await screen.findByRole("dialog", { name: "Already done" });
    expect(card).toHaveTextContent("Step 1 of 3");
    expect(card).toHaveTextContent("A green dot means in time.");
    await userEvent.click(within(card).getByRole("button", { name: "Skip tour" }));
    expect(screen.queryByRole("dialog", { name: "Already done" })).not.toBeInTheDocument();
    expect(localStorage.getItem("boothsync:tour:sync")).not.toBeNull();
  });

  it("walks the list, Play and Looks off?", async () => {
    expect(SYNC_TOUR.map((s) => [s.target, s.title, s.body])).toEqual([
      [".sync-list", "Already done", "BoothSync lined up your cameras. A green dot means in time."],
      [".sync-listen", "Play to check", "Watch the hands match the music."],
      [".sync-off", "Looks off?", "Press this only if a picture is early or late."],
    ]);
    localStorage.setItem("boothsync:tour:sync", "1");
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("button", { name: PLAY });
    for (const step of SYNC_TOUR) expect(document.querySelector(step.target)).not.toBeNull();
  });

  it("does not open on its own while the selected row has nothing to listen to; it opens once one that needs a look is selected", async () => {
    renderScreen();
    await screen.findByRole("grid", { name: "Cameras" });
    // r3 needs lining up by hand: the tour's Listen, Nudge and Accept targets aren't there
    expect(rowOf("Cam 3")).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("dialog", { name: "Already done" })).not.toBeInTheDocument();
    expect(localStorage.getItem("boothsync:tour:sync")).toBeNull();
    await userEvent.click(within(rowOf("Cam 2")).getByText("Cam 2"));
    expect(await screen.findByRole("dialog", { name: "Already done" })).toBeInTheDocument();
  });

  it("Help → Show the Sync tour opens it any time, even on a row with nothing to listen to", async () => {
    renderScreen();
    await screen.findByRole("grid", { name: "Cameras" });
    expect(screen.queryByRole("dialog", { name: "Already done" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Help" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Show the Sync tour" }));
    expect(await screen.findByRole("dialog", { name: "Already done" })).toBeInTheDocument();
  });

  it("Help → Show the Sync tour reopens it", async () => {
    localStorage.setItem("boothsync:tour:sync", "1");
    renderScreen();
    await screen.findByRole("grid", { name: "Cameras" });
    expect(screen.queryByRole("dialog", { name: "Already done" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Help" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Show the Sync tour" }));
    expect(await screen.findByRole("dialog", { name: "Already done" })).toBeInTheDocument();
  });

  it("while it is open, ↓ and ⌘↵ do nothing", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { r1: cam1Sync, r2: cam2Sync, r3: { ...sync("manual", 1), offset_s: -7 } } }));
    renderScreen();
    await screen.findByRole("dialog", { name: "Already done" });
    const before = rows().findIndex((r) => r.getAttribute("aria-selected") === "true");
    await userEvent.keyboard("{ArrowDown}");
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    expect(rows().findIndex((r) => r.getAttribute("aria-selected") === "true")).toBe(before);
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/sync");
  });
});

describe("Sync inspector: listen, nudge, accept, undo", () => {
  const before = (a: Element, b: Element) => expect(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const weak = () => set012({ sync: { r1: cam1Sync, r2: { ...cam2Sync, reasons: [info, warn("Weak match", "Only 3 of 9 windows agree.")] }, r3: sync("manual_required", 0) } });

  it("reads top to bottom: name, picture, why, Play and the two moves, Looks right, then More tools with everything else", async () => {
    a.getProject.mockResolvedValue(weak());
    renderScreen("/p/p1/sync?rec=r2");
    const play = await screen.findByRole("button", { name: PLAY });
    const insp = within(inspector());
    const head = insp.getByRole("heading", { level: 2 });
    expect(head).toHaveTextContent(/^Cam 2$/);
    const frame = insp.getByLabelText("Cam 2 picture");
    expect(inspector().querySelector(".proxy-frame figcaption")).toBeNull();
    const why = insp.getByText("Not sure about this one. Play it and check.");
    const reason = insp.getByText("Weak match");
    const early = insp.getByRole("button", { name: "Picture is early" });
    const late = insp.getByRole("button", { name: "Picture is late" });
    expect(insp.queryByText("Not moved yet.")).toBeNull();
    const right = insp.getByRole("button", { name: "Looks right" });
    expect(right).toHaveClass("btn", "primary", "sync-accept");
    const again = insp.getByRole("button", { name: "Try again automatically" });
    const tools = insp.getByRole("button", { name: "More tools" });
    expect(tools).toHaveAttribute("aria-expanded", "false");
    [head, frame, why, reason, play, early, late, right, again, tools].reduce((x, y) => (before(x, y), y));
    onePrimary();
    // no waveform, spots, view choices or numbers until asked for, and nothing fetched for them
    expect(insp.queryByRole("img", { name: /beats/ })).toBeNull();
    expect(insp.queryByRole("heading", { name: "Spots" })).toBeNull();
    expect(insp.queryByRole("radiogroup")).toBeNull();
    expect(a.getEnvelope).not.toHaveBeenCalled();
    expect(mainText()).not.toMatch(/confidence|ppm|window|How sure|%|\d:\d\d/i);

    await userEvent.click(tools);
    const wave = insp.getByRole("img", { name: /Music and Cam 2 beats/ });
    // the legend is the waveform's tooltip
    expect(wave.closest(".waveform")).toHaveAttribute("title", "Filled: the music · line: Cam 2 · drag the line to move it");
    const spots = insp.getByRole("heading", { name: "Spots" });
    const hand = insp.getByRole("button", { name: "Line up by hand" });
    expect(insp.getByText("Starts 1:01 before the music")).toBeInTheDocument();
    const warning = insp.getByText("Weak match", { selector: ".reason-short" });
    const foot = inspector().querySelector(".sync-foot")!;
    expect(foot).toHaveTextContent("1 of 1 spots agree");
    [tools, wave, spots, hand, warning, foot].reduce((x, y) => (before(x, y), y));
  });

  it("a camera that is in time shows its picture and one button, nothing else; Looks off? opens the fix and Looks right closes it", async () => {
    a.getProject.mockResolvedValue(allChecked());
    renderScreen("/p/p1/sync?rec=r1");
    const insp = () => within(inspector());
    await screen.findByLabelText("Cam 1 picture");
    expect(insp().getAllByRole("button").map((b) => b.textContent?.trim())).toEqual(["Play to check"]);
    await userEvent.click(within(rowOf("Cam 2")).getByRole("button", { name: "Cam 2 looks off?" }));
    expect(rowOf("Cam 2")).toHaveAttribute("aria-selected", "true");
    expect(within(rowOf("Cam 2")).getByRole("button", { name: "Cam 2 looks off?" })).toHaveAttribute("aria-expanded", "true");
    expect(insp().getByText("Play it and watch the hands.")).toBeInTheDocument();
    // nothing to save: it closes, and the one way on is still Next
    expect(insp().getByRole("button", { name: "Looks right" })).not.toHaveClass("primary");
    onePrimary();
    await userEvent.click(insp().getByRole("button", { name: "Looks right" }));
    expect(a.acceptSync).not.toHaveBeenCalled();
    expect(insp().getByRole("button", { name: "Play to check" })).toBeInTheDocument();
    // picking another camera closes it too
    await userEvent.click(within(rowOf("Cam 2")).getByRole("button", { name: "Cam 2 looks off?" }));
    await userEvent.click(within(rowOf("Cam 1")).getByText("Cam 1"));
    await userEvent.click(within(rowOf("Cam 2")).getByText("Cam 2"));
    expect(insp().getByRole("button", { name: "Play to check" })).toBeInTheDocument();
  });

  it("the check plays the music alone, round and round, over a few seconds", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await userEvent.click(await screen.findByRole("button", { name: "Play to check" }));
    await waitFor(() => expect(player.start).toHaveBeenCalled());
    const spec = (player.start.mock.calls[0] as unknown[])[0] as { masterUrl: string; cameraUrl: string | null; loop: boolean };
    expect(spec.cameraUrl).toBeNull();
    expect(spec.loop).toBe(true);
    const q = new URL(spec.masterUrl, "http://x").searchParams;
    expect(Number(q.get("end")) - Number(q.get("start"))).toBeCloseTo(8, 5);
  });

  it("'Picture is early' moves it one frame later and plays it again; 'Picture is late' the other way", async () => {
    let at = 0;
    a.nudge.mockImplementation(async (_p, _r, d) => {
      at += d;
      const next = { ...cam2Sync, nudge_s: at };
      a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r2: next } }));
      return next;
    });
    renderScreen("/p/p1/sync?rec=r2");
    await userEvent.click(await screen.findByRole("button", { name: "Picture is early" }));
    expect(a.nudge).toHaveBeenLastCalledWith("p1", "r2", FRAME);
    expect(player.prime).toHaveBeenCalled();
    await waitFor(() => expect(player.start).toHaveBeenCalledTimes(1));
    expect(await within(inspector()).findByText("Moved 1 frame later.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Picture is late" }));
    await waitFor(() => expect(a.nudge).toHaveBeenLastCalledWith("p1", "r2", -FRAME));
    // from the start of the clip, at once
    await waitFor(() => expect(player.start.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();
  });

  it("'Another spot' plays somewhere else in the recording", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await userEvent.click(await screen.findByRole("button", { name: "Cam 1 looks off?" }));
    await userEvent.click(screen.getByRole("button", { name: PLAY }));
    await waitFor(() => expect(player.start).toHaveBeenCalled());
    const url = () => ((player.start.mock.calls.at(-1) as unknown[])[0] as { masterUrl: string }).masterUrl;
    const first = url();
    await userEvent.click(screen.getByRole("button", { name: "Another spot" }));
    await waitFor(() => expect(url()).not.toBe(first));
  });

  it("Play's name follows its label: Play, then Stop", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    const play = await screen.findByRole("button", { name: PLAY });
    await userEvent.click(play);
    expect(play).toHaveAccessibleName("Stop");
    expect(play).toHaveAttribute("aria-pressed", "true");
  });

  it("moves say what they did: 'Moved 1 frame later.'", async () => {
    a.nudge.mockImplementation(async (_p, _r, d) => {
      a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r1: { ...cam1Sync, nudge_s: d } } }));
      return { ...cam1Sync, nudge_s: d };
    });
    renderScreen("/p/p1/sync?rec=r1");
    await nudgeKey();
    expect(a.nudge).toHaveBeenCalledWith("p1", "r1", FRAME);
    expect(await within(inspector()).findByText("Moved 1 frame later.")).toBeInTheDocument();
    // the screen reader hears the same plain words, not a signed offset
    expect(inspector().querySelector("[aria-live]")).toHaveTextContent(/^Cam 1: Moved 1 frame later\.\u200b?$/);
  });

  it("More tools holds the spots, the view and span, Loop and Line up by hand; Reset and Try again automatically are beside the moves", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r1: { ...cam1Sync, nudge_s: FRAME } } }));
    a.resyncOne.mockResolvedValue(job("j9", { kind: "sync", target: "r1", status: "queued" }));
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    const insp = within(inspector());
    for (const n of ["Start", "Middle", "End", "Loop", "Line up by hand", "Reset my moves", "Try again automatically"]) expect(insp.getByRole("button", { name: n })).toBeVisible();
    // the legend is a tooltip, not a line
    expect(insp.queryByText(/On the line/)).toBeNull();
    expect(insp.getByRole("heading", { name: "Spots" }).closest("[title]")).toHaveAttribute("title", "On the line: agrees · above or below: doesn't · faded: you've listened");
    expect(insp.getByRole("listbox", { name: "Check points" })).toBeVisible();
    expect(insp.getByRole("radiogroup", { name: "Show" })).toBeVisible();
    expect(insp.getByRole("radiogroup", { name: "Span" })).toBeVisible();
    expect(insp.getAllByRole("option")[1]).toHaveAccessibleName("Spot at 2:10, 4.0 ms above the line, listened");
    expect(insp.getAllByRole("option")[2]).toHaveAccessibleName(/doesn't agree$/);
    await userEvent.click(insp.getByRole("button", { name: "Try again automatically" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Sync this recording again?");
    expect(dialog).toHaveTextContent("Your moves (1 frame later) will be replaced.");
    expect(dialog).not.toHaveTextContent(/nudge|ms\b| f\b/);
    await userEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
    expect(a.resyncOne).toHaveBeenCalledWith("p1", "r1");
  });

  it("Details is one footer line, every number in its tooltip and for screen readers; a warning stays in view", async () => {
    a.getProject.mockResolvedValue(weak());
    renderScreen("/p/p1/sync?rec=r2");
    await ready();
    const insp = within(inspector());
    const foot = inspector().querySelector(".sync-foot")!;
    expect(foot.textContent).toMatch(/1 of 1 spots agree$/);
    expect(foot.getAttribute("title")).toMatch(/How sure: 48%/);
    const list = insp.getByLabelText("The numbers");
    expect(list).toHaveTextContent("How sure48%");
    expect(list).toHaveTextContent("Spots checked1 of 1");
    expect(list).toHaveTextContent(/In numbersStart −0:01:00\.720/);
    expect(insp.getByText("Weak match", { selector: ".reason-short" })).toBeVisible();
  });

  it("every shortcut works with focus anywhere in the inspector", async () => {
    a.nudge.mockImplementation(async (_p, _r, d) => ({ ...cam1Sync, nudge_s: d }));
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    const insp = within(inspector());
    const sel = () => insp.getAllByRole("option", { hidden: true }).findIndex((o) => o.getAttribute("aria-selected") === "true");
    const checkedIn = (name: string) => within(insp.getByRole("radiogroup", { name, hidden: true })).getByRole("radio", { checked: true, hidden: true }).textContent;
    expect(sel()).toBe(1);
    await userEvent.keyboard("]");
    expect(sel()).toBe(2);
    await userEvent.keyboard("[[");
    expect(sel()).toBe(1);
    await userEvent.keyboard("{Shift>}]{/Shift}");
    expect(sel()).toBe(3);
    await userEvent.keyboard("{Shift>}[[{/Shift}");
    expect(sel()).toBe(0);
    await userEvent.keyboard("{Alt>}]{/Alt}");
    expect(sel()).toBe(2);
    await userEvent.keyboard("{Alt>}[[{/Alt}");
    expect(sel()).toBe(2);
    await userEvent.keyboard("z");
    expect(checkedIn("Span")).toBe("1 s");
    await userEvent.keyboard("{Shift>}Z{/Shift}");
    expect(checkedIn("Span")).toBe("4 s");
    await userEvent.keyboard("b");
    expect(checkedIn("Show")).toBe("Waveform");
    await userEvent.keyboard(" ");
    expect(insp.getByRole("button", { name: "Stop" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.keyboard(" ");
    await userEvent.keyboard("{Alt>}{ArrowRight}{/Alt}");
    await waitFor(() => expect(a.nudge).toHaveBeenLastCalledWith("p1", "r1", FRAME));
    await userEvent.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    await waitFor(() => expect(a.nudge).toHaveBeenCalledTimes(2));
    expect(a.nudge.mock.calls[1][2]).toBeCloseTo(-FRAME, 9);
    await userEvent.keyboard("{Alt>}{Shift>}{ArrowRight}{/Shift}{/Alt}");
    await waitFor(() => expect(a.nudge).toHaveBeenCalledTimes(3));
    expect(a.nudge.mock.calls[2][2]).toBeCloseTo(0.01, 9);
    await userEvent.keyboard("{Alt>}{Shift>}{ArrowLeft}{/Shift}{/Alt}");
    await waitFor(() => expect(a.nudge).toHaveBeenCalledTimes(4));
    expect(a.nudge.mock.calls[3][2]).toBeCloseTo(-0.01, 9);
    a.nudge.mockClear();
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r1: { ...cam1Sync, nudge_s: 0.02 } } }));
    await act(async () => emit({ type: "project_changed", project_id: "p1" }));
    await waitFor(() => expect(insp.getByText("Moved 20 ms later.")).toBeInTheDocument());
    await userEvent.keyboard("{Alt>}0{/Alt}");
    await waitFor(() => expect(a.nudge).toHaveBeenCalledWith("p1", "r1", -0.02));
    await userEvent.keyboard("m");
    expect(screen.getByLabelText("Start time (where the recording starts in the music)")).toHaveFocus();
  });

  it("after an accept: Undo and the accent 'Next to review' that selects it; Undo puts it back and keeps the move", async () => {
    const accepted = { ...cam2Sync, nudge_s: FRAME, status: "ok" as const, pre_accept: { status: "needs_review" as const, accepted_overlaps: [] } };
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r2: { ...cam2Sync, nudge_s: FRAME } } }));
    a.acceptSync.mockImplementation(async () => {
      a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r2: accepted } }));
      return accepted;
    });
    a.unacceptSync.mockImplementation(async () => {
      a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r2: { ...cam2Sync, nudge_s: FRAME } } }));
      return { ...cam2Sync, nudge_s: FRAME };
    });
    renderScreen("/p/p1/sync?rec=r2");
    await userEvent.click(await screen.findByRole("button", { name: "Looks right" }));
    expect(await within(inspector()).findByText("You said this looks right.")).toBeInTheDocument();
    expect(within(inspector()).queryByRole("button", { name: "Looks right" })).toBeNull();
    const next = within(inspector()).getByRole("button", { name: "Next: check Cam 3" });
    expect(next).toHaveClass("primary");
    onePrimary();
    await userEvent.click(within(inspector()).getByRole("button", { name: "Undo" }));
    expect(a.unacceptSync).toHaveBeenCalledWith("p1", "r2");
    expect(await within(inspector()).findByText("Undone.")).toBeInTheDocument();
    expect(within(inspector()).getByRole("button", { name: "Looks right" })).toHaveClass("primary");
    expect(within(inspector()).getByText("Moved 1 frame later.")).toBeInTheDocument();
    expect(within(rowOf("Cam 2")).getByText("Not sure about this one")).toBeInTheDocument();
    expect(within(inspector()).queryByRole("button", { name: "Undo" })).toBeNull();
    onePrimary();
  });

  it("'Next to review' selects the next one that needs you", async () => {
    const accepted = { ...cam2Sync, status: "ok" as const, pre_accept: { status: "needs_review" as const, accepted_overlaps: [] } };
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r2: accepted } }));
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("button", { name: PLAY });
    expect(within(inspector()).getByText("You said this looks right.")).toBeInTheDocument();
    await userEvent.click(within(inspector()).getByRole("button", { name: "Next: check Cam 3" }));
    expect(rowOf("Cam 3")).toHaveAttribute("aria-selected", "true");
    expect(within(inspector()).getByRole("heading", { level: 2 })).toHaveTextContent("Cam 3");
  });

  it("a short restart clip placed by the camera clock says so: no green dot, no percent", async () => {
    const byClock = { ...sync("ok", 0.6), offset_s: 1800, reasons: [{ code: "placed_by_clock" as const, short: "Placed using camera clock", detail: "d", level: "info" as const }] };
    const p = set012({ sync: { r1: cam1Sync, r2: { ...cam2Sync, status: "ok" }, r3: byClock } });
    p.cameras[2].recordings[0].duration_s = 2.4;
    a.getProject.mockResolvedValue(p);
    renderScreen("/p/p1/sync?rec=r3");
    await screen.findByRole("grid", { name: "Cameras" });
    expect(within(inspector()).getByText("Too short to match by sound. Placed by the camera's clock.")).toBeInTheDocument();
    expect(rowOf("Cam 3").querySelector(".status-dot")).toHaveClass("offline");
    expect(within(rowOf("Cam 3")).getByText("Placed by its clock")).toBeInTheDocument();
    // it still counts as synced: nothing here needs you
    expect(strip()).not.toHaveTextContent(/need/);
  });

  it("with nothing left: the app bar's Next: Drops is the one way on, with no copy in the inspector", async () => {
    const accepted = { ...cam2Sync, status: "ok" as const, pre_accept: { status: "needs_review" as const, accepted_overlaps: [] } };
    a.getProject.mockResolvedValue(set012({ sync: { r1: cam1Sync, r2: accepted, r3: { ...sync("manual", 1), offset_s: -7 } } }));
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("button", { name: PLAY });
    expect(within(inspector()).queryByRole("button", { name: /Next: Drops/ })).toBeNull();
    expect(within(inspector()).queryByRole("button", { name: /Next: check/ })).toBeNull();
    onePrimary();
    const btn = screen.getByRole("button", { name: "Next: Drops" });
    expect(btn).toHaveClass("primary");
    await userEvent.click(btn);
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/drops");
  });

  it("a refused Undo (409 not_undoable) refetches, hides Undo and says it can't be undone any more", async () => {
    const accepted = { ...cam2Sync, status: "ok" as const, pre_accept: { status: "needs_review" as const, accepted_overlaps: [] } };
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r2: accepted } }));
    a.unacceptSync.mockImplementation(async () => {
      // something else was decided since: the stored result no longer carries pre_accept
      a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r2: { ...accepted, nudge_s: FRAME, pre_accept: null } } }));
      throw new ApiError(409, "not_undoable", "last decision was not an accept (decision_rev 4)");
    });
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("button", { name: PLAY });
    await userEvent.click(within(inspector()).getByRole("button", { name: "Undo" }));
    expect(await within(inspector()).findByText("This can't be undone any more.")).toBeInTheDocument();
    expect(within(inspector()).queryByRole("button", { name: "Undo" })).toBeNull();
    expect(within(inspector()).queryByRole("button", { name: "Try again" })).toBeNull();
    expect(inspector().textContent).not.toMatch(/decision_rev/);
  });

  it("other Undo errors are plain", async () => {
    const accepted = { ...cam2Sync, status: "ok" as const, pre_accept: { status: "needs_review" as const, accepted_overlaps: [] } };
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r2: accepted } }));
    a.unacceptSync.mockRejectedValue(new ApiError(500, "boom", "Traceback: KeyError 'pre_accept'"));
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("button", { name: PLAY });
    await userEvent.click(within(inspector()).getByRole("button", { name: "Undo" }));
    expect(await within(inspector()).findByText("Couldn't undo that. Try again.")).toBeInTheDocument();
    expect(inspector().textContent).not.toMatch(/Traceback|KeyError/);
  });

  it("any synced row points to the next one that needs you, without the Accepted notice", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("button", { name: PLAY });
    // the next one down the list (camera order), wrapping round
    expect(within(inspector()).getByRole("button", { name: "Next: check Cam 2" })).toHaveClass("primary");
    expect(within(inspector()).queryByText("You said this looks right.")).toBeNull();
    expect(within(inspector()).queryByRole("button", { name: "Undo" })).toBeNull();
    onePrimary();
  });

  it("while another camera syncs, one that is done can be checked, with no Next of its own", async () => {
    a.getProject.mockResolvedValue(allChecked());
    a.projectJobs.mockResolvedValue([job("j1", { kind: "sync", target: "r3", status: "running", progress: 0.4 })]);
    renderScreen("/p/p1/sync?rec=r1");
    expect(await screen.findByRole("button", { name: "Play to check" })).toBeEnabled();
    expect(await within(rowOf("Cam 3")).findByText("Syncing 40%")).toBeInTheDocument();
    expect(within(inspector()).queryByRole("button", { name: /Next/ })).toBeNull();
  });

  it("behind the soft gate (a recording out of reach), a synced row offers no Continue of its own", async () => {
    const p = allChecked();
    p.cameras.push(cam("Cam 4", [rec("r4", { offline: true })], "c4"));
    a.getProject.mockResolvedValue(p);
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("button", { name: PLAY });
    expect(strip()).toHaveTextContent("1 camera can't sync");
    expect(within(inspector()).queryByRole("button", { name: /Next: Drops/ })).toBeNull();
    expect(within(inspector()).queryByRole("button", { name: /Next: check/ })).toBeNull();
  });

  it("the waveform's name is plain: no signed offset", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    expect(within(inspector()).getByRole("img", { name: "Music and Cam 1 beats, 4 s around the selected spot" })).toBeInTheDocument();
  });

  it("the shortcut list uses the screen's words, with the same keys", () => {
    expect(SYNC_SHORTCUTS.map((s) => [s.keys, s.action])).toEqual([
      ["Space", "Play or stop"],
      ["↑ ↓", "Previous or next recording"],
      ["↵", "On a camera's row: go to its panel"],
      ["⇧N", "Next one that needs a look"],
      ["⌥← ⌥→", "Move the picture 1 frame earlier or later"],
      ["⌘Z ⇧⌘Z", "Undo or redo a move"],
      ["⌥⇧← ⌥⇧→", "Move it a little earlier or later"],
      ["⌥0", "Reset my moves"],
      ["⇧↵", "Looks right (in the panel)"],
      ["[ ]", "Previous or next spot"],
      ["⇧[ ⇧]", "First or last spot"],
      ["⌥[ ⌥]", "Previous or next spot that disagrees"],
      ["Z ⇧Z", "Span: 4 s, 1 s, ¼ s (in More tools)"],
      ["B", "Beats or waveform view (in More tools)"],
      ["M", "Line up by hand"],
      ["⌘↵", "Next: Drops"],
    ]);
  });

  it("a move after the accept hides Undo at once (the accept is no longer the last decision)", async () => {
    const accepted = { ...cam2Sync, status: "ok" as const, pre_accept: { status: "needs_review" as const, accepted_overlaps: [] } };
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r2: accepted } }));
    a.nudge.mockImplementation(() => new Promise(() => {}));
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("button", { name: PLAY });
    expect(within(inspector()).getByRole("button", { name: "Undo" })).toBeInTheDocument();
    await nudgeKey();
    expect(within(inspector()).queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("no Undo without pre_accept", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r2: { ...cam2Sync, status: "ok", pre_accept: null } } }));
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("button", { name: PLAY });
    expect(within(inspector()).queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("a failed sync: its status, a plain line, Try again and Details with the engine's words", async () => {
    a.projectJobs.mockResolvedValue([job("j1", { kind: "sync", target: "r1", status: "failed", error: "Traceback\nRuntimeError: moov atom not found", error_code: "cut_short" })]);
    a.resyncOne.mockResolvedValue(job("j2", { kind: "sync", target: "r1", status: "queued" }));
    renderScreen("/p/p1/sync?rec=r1");
    const insp = within(await screen.findByRole("region", { name: /^Check / }));
    expect(within(rowOf("Cam 1")).getByText("Couldn't sync")).toBeInTheDocument();
    expect(insp.getByText(/^Couldn't sync Cam \d\.$/)).toBeInTheDocument();
    // why, what to do and the engine's words wait under Details
    expect(insp.getByText(/^The file looks cut short/)).not.toBeVisible();
    expect(insp.getByText(/RuntimeError: moov atom not found/)).not.toBeVisible();
    expect(insp.getByRole("button", { name: "Try again" })).toHaveClass("primary");
    onePrimary();
    await userEvent.click(insp.getByRole("button", { name: "Try again" }));
    expect(a.resyncOne).toHaveBeenCalledWith("p1", "r1");
  });

  it("buttons in the inspector are at least --hit-min tall", () => {
    const appCss = read("../styles/app.css");
    expect(appCss).toMatch(/\.inspector \.btn[^{]*\{[^}]*min-height: var\(--hit-min\)/);
    expect(appCss).toMatch(/\.segmented \.btn[^{]*\{[^}]*min-height: var\(--hit-min\)/);
  });
});
