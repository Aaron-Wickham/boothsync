import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Edit, EditSettings, EditView, EngineEvent, ExportView, Project, Shot, SyncResult } from "../api/types";
import { FX } from "../lib/fxFixture";
import { NEW_GRADE } from "../lib/grading";
import { formatTimecode } from "../lib/timecode";
import { cameraCountKey, MINUS, type LaneInfo } from "../lib/timeline";
import { cam, EXPORT_SETTINGS, EXPORT_VIEW, job, media, project, rec, seeStepTours, sync } from "../test/fixtures";
import { drop, ready } from "../test/analysisFixtures";
import { openView, toggleView, viewIsOn } from "../test/viewMenu";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    api: { ...actual.api, getProject: vi.fn(), projectJobs: vi.fn(), health: vi.fn(), waveform: vi.fn(), getAnalysis: vi.fn(), getEdit: vi.fn() },
    subscribe: vi.fn(),
  };
});

/** the audition player: jsdom has no Web Audio (the Export preview's tests drive this fake) */
const audition = vi.hoisted(() => {
  let ended = () => {};
  return {
    prime: () => {},
    start: (() => Promise.resolve()) as (spec: { masterUrl: string | null }) => Promise<void>,
    stop: () => {},
    position: (() => null) as () => number | null,
    header: (() => null) as (name: string) => string | null,
    onEnded: (cb: () => void) => {
      ended = cb;
    },
    dispose: () => {},
    end: () => ended(),
  };
});
vi.mock("../lib/audition", () => ({ createAuditionPlayer: () => audition }));

import { api, ApiError, colourApi, subscribe } from "../api/client";
import App from "../App";
import { quiet } from "../test/quiet";
import VideoGrid from "../components/VideoGrid";

const a = vi.mocked(api);
let emit: (e: EngineEvent) => void = () => {};
const FPS = { num: 30000, den: 1001 };
const FRAME = 1001 / 30000;
const TRACK_W = 1000;

const placed = (offset_s: number, over: Partial<SyncResult> = {}): SyncResult => ({ ...sync("ok", 0.97), offset_s, ...over });

/**
 * Master 2000 s. Cam 1 (Wide): one recording at 100..1100. Cam 2 (DJ face): 50..550 (needs review)
 * and, after a battery swap, 1200..1800 offline without a proxy. Cam 3 (Crowd): one recording
 * that still needs an offset. Extent is the master: 0..2000 over 1000 px, so 1 px = 2 s.
 */
const set012 = (over: Partial<Project> = {}) =>
  project({
    master_audio: { ...media("/Volumes/T7/012/master.wav"), duration_s: 2000 },
    cameras: [
      cam("Cam 1", [rec("r1", { files: ["/Volumes/T7/012/GX010021.MP4"], duration_s: 1000 })], "c1"),
      {
        ...cam(
          "Cam 2",
          [
            rec("r2", { files: ["/Volumes/T7/012/GX010044.MP4", "/Volumes/T7/012/GX020044.MP4"], duration_s: 500 }),
            rec("r3", { files: ["/Volumes/T7/012/GX040044.MP4"], duration_s: 600, offline: true, proxy_path: null }),
          ],
          "c2",
        ),
        role: "dj_face",
      },
      { ...cam("Cam 3", [rec("r4", { files: ["/Volumes/T7/012/GX010051.MP4"] })], "c3"), role: "crowd" },
    ],
    sync: { r1: placed(100), r2: placed(50, { status: "needs_review", confidence: 0.5 }), r3: placed(1200), r4: sync("manual_required", 0) },
    ...over,
  });

function Where() {
  const l = useLocation();
  return <span data-testid="where">{l.pathname + l.search}</span>;
}
function renderScreen(path = "/p/p1/timeline") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <Where />
    </MemoryRouter>,
  );
}
/** The screen with all it reads answered and drawn: left to findBy, a busy Mac can still owe it the panel's own reads, and they land mid-test. */
async function openScreen(path?: string) {
  const r = renderScreen(path);
  await quiet();
  return r;
}
/** Cam 1 is used 100 to 600, Cam 2 1200 to 1600: the camera rows show on Cuts once there are cuts. */
const cutsView = (over: Partial<EditView> = {}): EditView => {
  const settings: EditSettings = { energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] };
  const shot = (start: number, end: number, camera_id: string): Shot => ({ start, end, camera_id, recording_id: null, locked: false, part_id: null, cut: "beat", alive: 0.5, flags: [], effects: [] });
  const shots = [shot(100, 300, "c1"), shot(300, 600, "c1"), shot(1200, 1600, "c2")];
  const edit: Edit = { schema_version: 1, created_at: "2026-01-01T00:00:00Z", seed: 1, inputs_hash: "h", settings, shots, stats: { alive: 50, shots: 3, median_shot_beats: 8, shares: [] }, notes: [] };
  return { status: "ready", edit, settings, effects: FX, footage: {}, blocked_reason: null, warning: null, ...over } as EditView;
};
/** On Cuts with cuts made: one row per camera. */
const openCuts = () => {
  a.getEdit.mockResolvedValue(cutsView());
  return openScreen("/p/p1/cuts");
};
const loaded = () => screen.findByTestId("tracks");

let play: ReturnType<typeof vi.spyOn>;
let pause: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.setItem("boothsync:tour:drops", "1"); // the Drops tour (it holds the keys while open) has its own tests in DropsPanel.test
  seeStepTours(); // so do the Cuts, Motion and Clips tours: their tests are at the end of this file (Clips: ClipsExport.test)
  vi.mocked(subscribe).mockImplementation((cb) => {
    emit = cb;
    return () => {};
  });
  a.getProject.mockResolvedValue(set012());
  a.projectJobs.mockResolvedValue([]);
  a.waveform.mockResolvedValue({ peaks: [0, 0] });
  a.getAnalysis.mockResolvedValue({ status: "pending", job_id: "a1", progress: 0, message: "" });
  a.getEdit.mockReturnValue(new Promise(() => {})); // the edit is not under test here: it never answers
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(TRACK_W);
  play = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  document.title = "";
});

const lane = (name: string) => screen.getByRole("group", { name: `${name} lane` });
const playhead = () => screen.getByRole("slider", { name: "Playhead" });
const readout = () => screen.getByRole("timer");
const masterAudio = () => document.querySelector("audio") as HTMLAudioElement;

describe("Timeline: lanes", () => {
  it("renders one coverage block per recording at left = toMaster(sync, 0) in timeline px", async () => {
    await openCuts();
    const b1 = await within(await screen.findByRole("group", { name: "Cam 1 lane" })).findAllByRole("button", { name: /GX/ });
    expect(b1).toHaveLength(1);
    expect(b1[0]).toHaveStyle({ left: "50px", width: "500px" });
    const b2 = within(lane("Cam 2")).getAllByRole("button", { name: /GX/ });
    expect(b2).toHaveLength(2);
    expect(b2[0]).toHaveStyle({ left: "25px", width: "250px" });
    expect(b2[1]).toHaveStyle({ left: "600px", width: "300px" });
  });

  it("names a block with camera, file, master span and status", async () => {
    await openCuts();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    expect(within(lane("Cam 2")).getByRole("button", { name: "Cam 2 GX010044, 0:50.0 to 9:10.0, Needs a look" })).toBeInTheDocument();
    expect(within(lane("Cam 1")).getByRole("button", { name: "Cam 1 GX010021, 1:40.0 to 18:20.0, In time" })).toBeInTheDocument();
  });

  it("marks a status edge on blocks that are not ok; the file's name is in the tooltip", async () => {
    await openCuts();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    const nr = within(lane("Cam 2")).getByRole("button", { name: /GX010044/ });
    expect(nr).toHaveClass("edge-review");
    expect(nr).toHaveTextContent("");
    expect(nr).toHaveAttribute("title", expect.stringContaining("GX010044"));
    expect(within(lane("Cam 1")).getByRole("button", { name: /GX010021/ }).className).not.toMatch(/edge-/);
  });

  it("hatches an offline block and keeps the word Offline in it", async () => {
    await openCuts();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    const off = within(lane("Cam 2")).getByRole("button", { name: /GX040044/ });
    expect(off).toHaveClass("hatch-offline");
    expect(off).toHaveTextContent("Offline");
  });

  it("lists recordings it can't place in the lane head, with Line up per recording that needs one", async () => {
    await openCuts();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    expect(within(lane("Cam 3")).queryAllByRole("button", { name: /GX/ })).toHaveLength(0);
    expect(lane("Cam 3")).not.toHaveTextContent("not synced"); // never drawn over coverage
    const head = screen.getByTestId("lane-head-c3");
    expect(head).toHaveTextContent("1 not synced: GX010051");
    expect(within(head).getByRole("link", { name: "Line up GX010051 by hand" })).toHaveAttribute("href", "/p/p1/sync?rec=r4");
  });

  it("a recording still syncing says so and offers no link", async () => {
    const p = set012();
    p.cameras[2].recordings.push(rec("r5", { files: ["/Volumes/T7/012/GX020051.MP4"] }));
    a.getProject.mockResolvedValue(p);
    a.projectJobs.mockResolvedValue([job("j5", { kind: "sync", target: "r5", status: "running" })]);
    await openCuts();
    const head = await screen.findByTestId("lane-head-c3");
    expect(head).toHaveTextContent("2 not synced");
    expect(head).toHaveTextContent("GX020051 (syncing)");
    expect(within(head).getAllByRole("link")).toHaveLength(1);
  });

  it("set by hand gets its badge and an ok-coloured edge", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r1: placed(100, { status: "manual" }) } }));
    await openCuts();
    const head = await screen.findByTestId("lane-head-c1");
    // a dot beside the name, its word for screen readers and on hover
    expect(within(head).getByText("Set by hand").parentElement).toHaveClass("lane-dot", "ok");
    expect(within(head).getByText("Set by hand").parentElement).toHaveAttribute("title", "Set by hand");
    expect(within(lane("Cam 1")).getByRole("button", { name: /GX010021/ })).toHaveClass("edge-ok");
  });

  it("puts label, role and the most urgent badge in each lane header", async () => {
    await openCuts();
    const head = await screen.findByTestId("lane-head-c2");
    expect(head).toHaveTextContent("Cam 2");
    expect(within(head).getByTitle(/DJ face/)).toBeInTheDocument();
    // a dot beside the name, its word for screen readers and on hover
    expect(within(head).getByText("Needs a look").parentElement).toHaveClass("lane-dot", "review");
    expect(within(head).getByText("Needs a look").parentElement).toHaveAttribute("title", "Needs a look");
    expect(within(screen.getByTestId("lane-head-c1")).queryByText(/In time|listen|by hand/)).toBeNull();
    expect(within(screen.getByTestId("lane-head-c3")).getByText("Line up by hand")).toBeInTheDocument();
  });

  it("says why in a visible lane note, the block title and its label", async () => {
    const base = set012();
    a.getProject.mockResolvedValue(
      set012({
        sync: { ...base.sync, r2: { ...base.sync.r2, status: "needs_review", reasons: [{ code: "low_agreement", short: "Weak match", detail: "Only 3 of 9 windows agree.", level: "warn" }] } },
      }),
    );
    await openCuts();
    const head = await screen.findByTestId("lane-head-c2");
    expect(head).toHaveTextContent("GX010044: Weak match");
    const block = within(lane("Cam 2")).getByRole("button", { name: /GX010044.*Needs a look: Weak match/ });
    expect(block).toHaveAttribute("title", expect.stringContaining("Weak match"));
  });

  it("shows a running badge while a camera's sync job runs", async () => {
    a.projectJobs.mockResolvedValue([job("j1", { kind: "sync", target: "r1", status: "running" })]);
    await openCuts();
    const head = await screen.findByTestId("lane-head-c1");
    // a dot beside the name, its word for screen readers and on hover
    expect(within(head).getByText("Running").parentElement).toHaveClass("lane-dot", "running");
    expect(within(head).getByText("Running").parentElement).toHaveAttribute("title", "Running");
  });

  it("draws ruler ticks adapted to the zoom", async () => {
    await openScreen();
    await loaded();
    // 2000 s over 1000 px: 5 min ticks
    const ruler = screen.getByTestId("ruler");
    expect(within(ruler).getByText("5:00")).toBeInTheDocument();
    expect(within(ruler).getByText("30:00")).toBeInTheDocument();
    expect(within(ruler).queryByText("1:00")).toBeNull();
  });
});

describe("Timeline: master waveform", () => {
  const wave = () => screen.getByTestId("master-lane").querySelector(".tl-wave") as HTMLElement;

  it("fetches frequency bands for the visible range at one point per px", async () => {
    await openScreen();
    await waitFor(() => expect(a.waveform).toHaveBeenCalledWith("p1", "master", 0, 2000, TRACK_W, { bands: true }));
  });

  it("draws the bands when the engine sends them", async () => {
    a.waveform.mockImplementation(async (_id, _s, _a, _b, points = 1) => ({
      peaks: Array.from({ length: points * 2 }, (_, i) => (i % 2 ? 0.5 : -0.5)),
      bands: { low: Array(points).fill(0.6), mid: Array(points).fill(0.3), high: Array(points).fill(0.1) },
    }));
    await openScreen();
    await waitFor(() => expect(wave()).toHaveAttribute("data-bands", "true"));
  });

  it("a response without bands draws today's single-colour waveform", async () => {
    await openScreen();
    await waitFor(() => expect(a.waveform).toHaveBeenCalled());
    await waitFor(() => expect(wave()).toHaveAttribute("data-bands", "false"));
    expect(screen.queryByText(/Waveform unavailable/)).toBeNull();
  });

  it("a failed banded request falls back to the single-colour peaks, without an error", async () => {
    a.waveform.mockImplementation(async (...args: unknown[]) => {
      if ((args[5] as { bands?: boolean } | undefined)?.bands) throw new Error("no bands here");
      return { peaks: [0, 1] };
    });
    await openScreen();
    await waitFor(() => expect(a.waveform).toHaveBeenCalledWith("p1", "master", 0, 2000, TRACK_W));
    await waitFor(() => expect(wave()).toHaveAttribute("data-bands", "false"));
    expect(screen.queryByText(/Waveform unavailable/)).toBeNull();
  });

  it("no session latch: a refused banded request falls back for that view only; the next view asks for bands again", async () => {
    a.waveform.mockImplementation(async (...args: unknown[]) => {
      if ((args[5] as { bands?: boolean } | undefined)?.bands) throw new ApiError(400, "bad_request", "bands");
      return { peaks: [0, 1] };
    });
    await openScreen();
    await waitFor(() => expect(a.waveform).toHaveBeenCalledWith("p1", "master", 0, 2000, TRACK_W));
    const banded = () => a.waveform.mock.calls.filter((c) => (c[5] as { bands?: boolean } | undefined)?.bands).length;
    expect(banded()).toBe(1);
    const calls = a.waveform.mock.calls.length;
    fireEvent.keyDown(window, { key: "=", code: "Equal" });
    await waitFor(() => expect(banded()).toBe(2));
    await waitFor(() => expect(a.waveform.mock.calls.length).toBe(calls + 2)); // banded, then plain again
    expect(wave()).toHaveAttribute("data-bands", "false");
  });

  it("says when the waveform can't load at all and retries", async () => {
    a.waveform.mockRejectedValueOnce(new Error("boom")).mockRejectedValueOnce(new Error("boom")); // banded, then plain
    await openScreen();
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.getByText(/Waveform unavailable\./)).toBeInTheDocument();
    expect(a.waveform).toHaveBeenCalledTimes(2);
    fireEvent.click(retry);
    await waitFor(() => expect(a.waveform).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.queryByText(/Waveform unavailable/)).toBeNull());
  });
});

describe("Timeline: video grid", () => {
  it("shows every camera at once, labelled with name and role, muted", async () => {
    await openScreen();
    await loaded();
    const grid = screen.getByRole("region", { name: "Cameras" });
    expect(within(grid).getByText("Cam 1 · Wide")).toBeInTheDocument();
    expect(within(grid).getByText("Cam 2 · DJ face")).toBeInTheDocument();
    expect(within(grid).getByText("Cam 3 · Crowd")).toBeInTheDocument();
    const vids = grid.querySelectorAll("video");
    expect(vids.length).toBe(2); // r1 and r2 have proxies; r3 has none, r4 can't be placed
    vids.forEach((v) => expect(v.muted).toBe(true));
    expect(grid.querySelector('video[aria-label="Cam 2, DJ face"]')).not.toBeNull();
  });

  it("slates: no footage before a camera starts, not synced for an unplaced camera", async () => {
    await openScreen();
    await loaded();
    expect(within(screen.getByTestId("tile-c1")).getByText("No footage here")).toBeInTheDocument();
    expect(within(screen.getByTestId("tile-c3")).getByText("Not synced")).toBeInTheDocument();
  });

  it("offline slate where an offline recording has no proxy", async () => {
    await openScreen();
    await loaded();
    fireEvent.pointerDown(screen.getByTestId("tracks"), { clientX: 700, pointerId: 1 }); // 1400 s
    fireEvent.pointerUp(window, { clientX: 700, pointerId: 1 });
    expect(within(screen.getByTestId("tile-c2")).getByText("Offline. Connect the drive.")).toBeInTheDocument();
    // Cam 1 stopped at 1100 s
    expect(within(screen.getByTestId("tile-c1")).getByText("No footage here")).toBeInTheDocument();
  });

  it("shows the sync badge on a tile that is not ok", async () => {
    await openScreen();
    await loaded();
    expect(within(screen.getByTestId("tile-c2")).getByText("Needs a look")).toBeInTheDocument();
    expect(within(screen.getByTestId("tile-c1")).queryByText("In time")).toBeNull();
  });

  it("double-click maximises a tile, Esc restores", async () => {
    await openScreen();
    await loaded();
    fireEvent.doubleClick(screen.getByRole("button", { name: "Cam 2, DJ face" }));
    // the other tiles stay mounted (their buffers survive) but hidden, and the tile says so
    expect(screen.getByTestId("tile-c1")).not.toBeVisible();
    expect(screen.getByTestId("tile-c2")).toHaveClass("max");
    expect(within(screen.getByTestId("tile-c2")).getByText("2 cameras hidden")).toBeInTheDocument();
    expect(within(screen.getByTestId("tile-c2")).getByRole("button", { name: "Restore · Esc" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByTestId("tile-c1")).toBeVisible();
    expect(screen.getByRole("button", { name: "Cam 2, DJ face" })).toHaveFocus();
  });

  it("clicking a tile selects that camera", async () => {
    await openScreen();
    await loaded();
    const t2 = screen.getByRole("button", { name: "Cam 2, DJ face" });
    expect(t2).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(t2);
    expect(t2).toHaveAttribute("aria-pressed", "true");
    // focus selects too
    fireEvent.focus(screen.getByRole("button", { name: "Cam 1, Wide" }));
    expect(screen.getByRole("button", { name: "Cam 1, Wide" })).toHaveAttribute("aria-pressed", "true");
  });

  it("a visible maximise button per tile; ↵ on a focused tile maximises", async () => {
    await openScreen();
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: "Maximize Cam 1" }));
    expect(screen.getByTestId("tile-c1")).toHaveClass("max");
    fireEvent.click(screen.getByRole("button", { name: "Restore · Esc" }));
    expect(screen.getByTestId("tile-c2")).toBeVisible();
    fireEvent.keyDown(screen.getByRole("button", { name: "Cam 2, DJ face" }), { key: "Enter" });
    expect(screen.getByTestId("tile-c2")).toHaveClass("max");
  });

  it("shows the selected camera's sync numbers in its caption", async () => {
    await openScreen();
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: "Cam 1, Wide" }));
    expect(within(screen.getByTestId("tile-c1")).getByText("Starts 1:40 after the music · 97% sure")).toBeInTheDocument();
  });

  it("dims a tile's picture while its seek is in flight", async () => {
    await openScreen();
    await loaded();
    fireEvent.pointerDown(screen.getByTestId("tracks"), { clientX: 300, pointerId: 1 }); // 600 s, inside Cam 1
    fireEvent.pointerUp(window, { clientX: 300, pointerId: 1 });
    const v1 = document.querySelector('video[aria-label="Cam 1, Wide"]') as HTMLVideoElement;
    fireEvent(v1, new Event("seeking"));
    expect(screen.getByTestId("tile-c1")).toHaveClass("seeking");
    fireEvent(v1, new Event("seeked"));
    expect(screen.getByTestId("tile-c1")).not.toHaveClass("seeking");
  });

  it("a preview that fails to load says so and can be tried again", async () => {
    await openScreen();
    await loaded();
    fireEvent.pointerDown(screen.getByTestId("tracks"), { clientX: 300, pointerId: 1 }); // 600 s, inside Cam 1
    fireEvent.pointerUp(window, { clientX: 300, pointerId: 1 });
    const v1 = document.querySelector('video[aria-label="Cam 1, Wide"]') as HTMLVideoElement;
    const load = vi.spyOn(v1, "load");
    fireEvent(v1, new Event("error"));
    const tile = screen.getByTestId("tile-c1");
    expect(within(tile).getByText("Couldn't load the preview.")).toBeInTheDocument();
    expect(within(tile).queryByRole("button", { name: "Retry" })).toBeNull(); // one retry wording
    fireEvent.click(within(tile).getByRole("button", { name: "Try again" }));
    expect(load).toHaveBeenCalled();
    expect(within(tile).queryByText("Couldn't load the preview.")).toBeNull();
  });

  it("footage without its preview yet plays from its own files, and hands over to the preview", async () => {
    const p = set012();
    p.cameras[0].recordings[0].proxy_path = null;
    a.getProject.mockResolvedValue(p);
    a.projectJobs.mockResolvedValue([job("jp", { kind: "proxy", target: "r1", status: "running" })]);
    await openScreen();
    await loaded();
    fireEvent.keyDown(window, { key: "ArrowDown" }); // 50 s
    fireEvent.keyDown(window, { key: "ArrowDown" }); // 100 s: Cam 1 starts
    const tile = within(screen.getByTestId("tile-c1"));
    expect(tile.queryByText(/still being made/)).toBeNull();
    const own = () => [...document.querySelectorAll<HTMLVideoElement>('[data-testid="tile-c1"] video[data-original]')];
    expect(own()).toHaveLength(2);
    expect(own().filter((v) => v.getAttribute("src") === "/api/projects/p1/originals/r1/0")).toHaveLength(1);
    // one that can't be played after all waits for its preview
    fireEvent.error(own().find((v) => v.getAttribute("aria-label"))!);
    expect(tile.getByText("The preview is still being made. It plays when it's ready.")).toBeInTheDocument();
    expect(own()).toHaveLength(0);
  });

  it("its own file that can't be played, with no preview on its way, says so and can be tried again", async () => {
    const p = set012();
    p.cameras[0].recordings[0].proxy_path = null;
    a.getProject.mockResolvedValue(p);
    a.projectJobs.mockResolvedValue([]);
    await openScreen();
    await loaded();
    fireEvent.keyDown(window, { key: "ArrowDown" });
    fireEvent.keyDown(window, { key: "ArrowDown" }); // 100 s: Cam 1 starts
    const tile = within(screen.getByTestId("tile-c1"));
    const own = () => [...document.querySelectorAll<HTMLVideoElement>('[data-testid="tile-c1"] video[data-original]')];
    const first = own();
    fireEvent.error(first.find((v) => v.getAttribute("aria-label"))!);
    expect(tile.getByText("Couldn't play the original file.")).toBeInTheDocument();
    fireEvent.click(tile.getByRole("button", { name: "Try again" }));
    expect(tile.queryByText("Couldn't play the original file.")).toBeNull();
    expect(own()).toHaveLength(2);
    expect(first).not.toContain(own()[0]);
  });

  it("its own files stay up until the preview that came in shows the same moment", async () => {
    const p = set012();
    p.cameras[0].recordings[0].proxy_path = null;
    const camera = p.cameras[0];
    const block = { recId: "r1", start: 0, end: 100, hasProxy: false, original: true } as unknown as LaneInfo["blocks"][number];
    const lane = (hasProxy: boolean) => ({ camera, blocks: [{ ...block, hasProxy, original: !hasProxy }], unsyncedStatus: {} }) as unknown as LaneInfo;
    const events = { register: vi.fn(), registerOriginal: vi.fn(), onSeeked: vi.fn() };
    const grid = (l: LaneInfo) => (
      <VideoGrid lanes={[l]} projectId="p1" sync={{}} active={{ c1: "r1" }} outputAspect={16 / 9} selectedCam={null} maximised={null} onSelect={() => {}} onToggleMax={() => {}} events={events} />
    );
    const { container, rerender } = render(grid(lane(false)));
    const own = () => container.querySelectorAll("video[data-original]").length;
    expect(own()).toBe(2);
    rerender(grid(lane(true)));
    expect(own()).toBe(2); // the preview is there, with nothing to show yet
    const preview = container.querySelector<HTMLVideoElement>("video:not([data-original])")!;
    Object.defineProperty(preview, "readyState", { value: 4, configurable: true });
    preview.currentTime = 40;
    fireEvent.seeked(preview);
    expect(own()).toBe(2); // another moment
    preview.currentTime = 0;
    fireEvent.seeked(preview);
    expect(own()).toBe(0);
  });

  it("a proxy still building of footage that can't be played says it will play when ready", async () => {
    const p = set012();
    p.cameras[0].recordings[0].proxy_path = null;
    p.cameras[0].recordings[0].media[0].video_codec = "prores";
    a.getProject.mockResolvedValue(p);
    a.projectJobs.mockResolvedValue([job("jp", { kind: "proxy", target: "r1", status: "running" })]);
    await openScreen();
    await loaded();
    fireEvent.keyDown(window, { key: "ArrowDown" }); // 50 s
    fireEvent.keyDown(window, { key: "ArrowDown" }); // 100 s: Cam 1 starts
    expect(within(screen.getByTestId("tile-c1")).getByText("The preview is still being made. It plays when it's ready.")).toBeInTheDocument();
  });

  it("puts the 16:9 crop guide on an 8:7 picture", async () => {
    const p = set012();
    p.cameras[0].recordings[0].media = [{ ...media("/x/GX010021.MP4"), aspect_label: "8:7" }];
    a.getProject.mockResolvedValue(p);
    await openScreen();
    await loaded();
    fireEvent.pointerDown(screen.getByTestId("tracks"), { clientX: 300, pointerId: 1 }); // 600 s: both cameras have footage
    fireEvent.pointerUp(window, { clientX: 300, pointerId: 1 });
    expect(screen.getByTestId("tile-c1").querySelector(".crop-guide")).not.toBeNull();
    expect(screen.getByTestId("tile-c2").querySelector(".crop-guide")).toBeNull();
  });
});

describe("Timeline: transport and seeking", () => {
  it("reads drop-frame timecode at the project fps; the duration is short, its frames and the fps on hover", async () => {
    await openScreen();
    await loaded();
    expect(readout()).toHaveTextContent("00:00:00;00");
    expect(readout()).toHaveAttribute("aria-live", "off");
    expect(readout()).toHaveAttribute("title", expect.stringContaining("29.97 fps"));
    expect(readout()).toHaveAttribute("title", expect.stringContaining("33:20 long"));
    expect(screen.getByText(`of ${formatTimecode(2000, FPS)} · 29.97 fps`)).toHaveClass("sr-only");
  });

  it("click on a lane seeks the master and every follower", async () => {
    await openScreen();
    await loaded();
    fireEvent.pointerDown(screen.getByTestId("tracks"), { clientX: 250, pointerId: 1 }); // 500 s
    fireEvent.pointerUp(window, { clientX: 250, pointerId: 1 });
    expect(masterAudio().currentTime).toBeCloseTo(500);
    expect(readout()).toHaveTextContent(formatTimecode(500, FPS));
    expect(playhead()).toHaveAttribute("aria-valuetext", formatTimecode(500, FPS));
    const v1 = document.querySelector('video[aria-label="Cam 1, Wide"]') as HTMLVideoElement;
    expect(v1.currentTime).toBeCloseTo(400); // offset 100
  });

  it("dragging scrubs: the playhead follows, followers catch up on release", async () => {
    await openScreen();
    await loaded();
    const tracks = screen.getByTestId("tracks");
    fireEvent.pointerDown(tracks, { clientX: 100, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 300, pointerId: 1 });
    expect(readout()).toHaveTextContent(formatTimecode(600, FPS));
    fireEvent.pointerUp(window, { clientX: 320, pointerId: 1 });
    const v1 = document.querySelector('video[aria-label="Cam 1, Wide"]') as HTMLVideoElement;
    expect(v1.currentTime).toBeCloseTo(540);
  });

  it("Space does not toggle playback while the jobs popover is open", async () => {
    await openScreen();
    await loaded();
    fireEvent.click(await screen.findByRole("button", { name: /No jobs/ }));
    expect(screen.getByRole("dialog", { name: /Jobs/ })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    expect(play).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: /Jobs/ })).toBeNull();
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    expect(play).toHaveBeenCalled();
  });

  it("Space plays, K pauses", async () => {
    await openScreen();
    await loaded();
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    expect(play).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "k", code: "KeyK" });
    expect(pause).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
  });

  it("an external pause of the master (not ours) stops playback", async () => {
    await openScreen();
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    act(() => {
      masterAudio().dispatchEvent(new Event("pause"));
    });
    expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
  });

  it("a master that fails to load disables Play with the reason and a retry", async () => {
    await openScreen();
    await loaded();
    const load = vi.spyOn(masterAudio(), "load");
    act(() => {
      masterAudio().dispatchEvent(new Event("error"));
    });
    expect(screen.getByRole("button", { name: "Play" })).toBeDisabled();
    expect(screen.getByText("Couldn't load the music.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(load).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Play" })).toBeEnabled();
  });

  it("says when the master is buffering while playing", async () => {
    await openScreen();
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    act(() => {
      masterAudio().dispatchEvent(new Event("waiting"));
    });
    expect(screen.getByText("Loading the music…")).toBeInTheDocument();
    act(() => {
      masterAudio().dispatchEvent(new Event("playing"));
    });
    expect(screen.queryByText("Loading the music…")).toBeNull();
  });

  it("arrows step one frame (five with shift); Home and End jump to the master's ends", async () => {
    await openScreen();
    await loaded();
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(masterAudio().currentTime).toBeCloseTo(FRAME);
    fireEvent.keyDown(window, { key: "ArrowRight", shiftKey: true });
    expect(masterAudio().currentTime).toBeCloseTo(6 * FRAME);
    fireEvent.keyDown(window, { key: "End" });
    expect(masterAudio().currentTime).toBeCloseTo(2000);
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(masterAudio().currentTime).toBeCloseTo(2000);
    fireEvent.keyDown(window, { key: "Home" });
    expect(masterAudio().currentTime).toBe(0);
  });

  it("J jumps back 5 s and L plays", async () => {
    await openScreen();
    await loaded();
    fireEvent.keyDown(window, { key: "End" });
    fireEvent.keyDown(window, { key: "j", code: "KeyJ" });
    expect(masterAudio().currentTime).toBeCloseTo(1995);
    fireEvent.keyDown(window, { key: "l", code: "KeyL" });
    expect(play).toHaveBeenCalled();
  });

  it("↑ / ↓ jump between coverage edges", async () => {
    await openScreen();
    await loaded();
    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(masterAudio().currentTime).toBeCloseTo(50);
    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(masterAudio().currentTime).toBeCloseTo(100);
    fireEvent.keyDown(window, { key: "ArrowUp" });
    expect(masterAudio().currentTime).toBeCloseTo(50);
  });

  it("↵ on a coverage block seeks to its start", async () => {
    await openCuts();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    const b = within(lane("Cam 2")).getByRole("button", { name: /GX040044/ });
    b.focus();
    fireEvent.click(b, { detail: 0 });
    expect(masterAudio().currentTime).toBeCloseTo(1200);
  });

  it("= zooms in around the playhead, \\ fits the whole set again", async () => {
    await openCuts();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    fireEvent.keyDown(window, { key: "=" });
    const b = within(lane("Cam 1")).getByRole("button", { name: /GX010021/ });
    // view 0..1000 s: the block starts at 100 px and runs off the right edge (clipped at it)
    expect(b).toHaveStyle({ left: "100px", width: "900px" });
    fireEvent.keyDown(window, { key: "\\" });
    expect(b).toHaveStyle({ width: "500px", left: "50px" });
  });

  it("reads punctuation keys by code too (layout-independent), and a jump off screen brings the view along", async () => {
    await openCuts();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    fireEvent.keyDown(window, { key: "", code: "Equal" }); // view 0..1000 s
    expect(within(lane("Cam 2")).queryByRole("button", { name: /GX040044/ })).toBeNull();
    fireEvent.keyDown(window, { key: "End" }); // 2000 s: the view pages to 1000..2000
    expect(within(lane("Cam 2")).getByRole("button", { name: /GX040044/ })).toHaveStyle({ left: "200px" });
    fireEvent.keyDown(window, { key: "", code: "Backslash" });
    expect(within(lane("Cam 1")).getByRole("button", { name: /GX010021/ })).toHaveStyle({ left: "50px", width: "500px" });
  });

  describe("rows", () => {
    const LANES = "boothsync:lanes:p1";
    beforeEach(() => window.localStorage.removeItem(LANES));
    afterEach(() => window.localStorage.removeItem(LANES));
    const timeline = () => screen.findByRole("region", { name: "Timeline" });
    const grip = (name: string) => screen.getByRole("separator", { name: `${name} row height` });
    const h = (tl: HTMLElement, v: string) => tl.style.getPropertyValue(v);
    const dragGrip = (name: string, dy: number) => {
      fireEvent.pointerDown(grip(name), { clientY: 100, pointerId: 1, button: 0 });
      fireEvent.pointerMove(grip(name), { clientY: 100 + dy, pointerId: 1 });
    };

    it("a row's bottom edge sizes just that row, live; double-click puts it back; the arrows work too", async () => {
      await openCuts();
      const tl = await timeline();
      await screen.findByRole("group", { name: "Cam 1 lane" });
      dragGrip("Music", 30);
      expect(h(tl, "--master-lane-h")).toBe("86px"); // before the release
      fireEvent.pointerUp(grip("Music"), { clientY: 130, pointerId: 1 });
      expect(h(tl, "--master-lane-h")).toBe("86px");
      expect(h(tl, "--song-row-h")).toBe("");
      expect(grip("Music")).toHaveAttribute("aria-valuenow", "86");
      fireEvent.keyDown(grip("Music"), { key: "ArrowDown" });
      expect(h(tl, "--master-lane-h")).toBe("90px");
      fireEvent.doubleClick(grip("Music"));
      expect(h(tl, "--master-lane-h")).toBe(""); // the design's own height
      dragGrip("Cam 1", -300);
      fireEvent.pointerUp(grip("Cam 1"), { clientY: -200, pointerId: 1 });
      expect(h(tl, "--cam-h-0")).toBe("20px"); // never smaller
      expect(h(tl, "--cam-h-1")).toBe("28px");
    });

    it("a cancelled drag leaves the row as it was", async () => {
      await openScreen();
      const tl = await timeline();
      dragGrip("Music", 30);
      fireEvent.pointerCancel(grip("Music"), { pointerId: 1 });
      expect(h(tl, "--master-lane-h")).not.toBe("86px");
      expect(document.body).not.toHaveClass("ws-dragging-y");
    });

    it("Esc, or a window that loses focus, puts a row being dragged back", async () => {
      await openScreen();
      const tl = await timeline();
      const stop = [() => fireEvent.keyDown(window, { key: "Escape" }), () => fireEvent.blur(window)];
      for (const how of stop) {
        dragGrip("Music", 30);
        const during = h(tl, "--master-lane-h");
        how();
        fireEvent.pointerUp(window, { clientY: 130, pointerId: 1 });
        expect(h(tl, "--master-lane-h")).not.toBe(during);
        expect(document.body).not.toHaveClass("ws-dragging-y");
      }
    });

    it("the chevron folds a row to a line and reopens it as tall as it was", async () => {
      await openCuts();
      const tl = await timeline();
      await screen.findByRole("group", { name: "Cam 1 lane" });
      dragGrip("Music", 30);
      fireEvent.pointerUp(grip("Music"), { clientY: 130, pointerId: 1 });
      const fold = screen.getByRole("button", { name: "Collapse the Music row" });
      expect(fold).toHaveAttribute("aria-expanded", "true");
      fireEvent.click(fold);
      expect(h(tl, "--master-lane-h")).toBe("20px");
      expect(screen.queryByRole("separator", { name: "Music row height" })).toBeNull();
      const open = screen.getByRole("button", { name: "Open the Music row" });
      expect(open).toHaveAttribute("aria-expanded", "false");
      fireEvent.click(open);
      expect(h(tl, "--master-lane-h")).toBe("86px");
    });

    it("one chevron folds all the cameras into one line", async () => {
      await openCuts();
      await timeline();
      await screen.findByRole("group", { name: "Cam 1 lane" });
      fireEvent.click(screen.getByRole("button", { name: "Collapse all cameras" }));
      expect(screen.queryByRole("group", { name: "Cam 1 lane" })).toBeNull();
      expect(document.querySelectorAll(".tl-cams-line .cov-line").length).toBeGreaterThan(1);
      fireEvent.click(screen.getByRole("button", { name: "Open all cameras" }));
      expect(lane("Cam 1")).toBeInTheDocument();
    });

    it("heights and folds are still there after leaving the project, on any step", async () => {
      const first = await openCuts();
      await screen.findByRole("group", { name: "Cam 1 lane" });
      await timeline();
      dragGrip("Music", 30);
      fireEvent.pointerUp(grip("Music"), { clientY: 130, pointerId: 1 });
      fireEvent.click(screen.getByRole("button", { name: "Collapse the Sections row" }));
      first.unmount();
      await openScreen("/p/p1/motion");
      const tl = await timeline();
      await waitFor(() => expect(h(tl, "--master-lane-h")).toBe("162px")); // its 86, and the camera rows' room
      expect(h(tl, "--part-row-h")).toBe("20px");
    });

    it("Music never takes so much of the cameras' room that Cuts and Motion leave the timeline", async () => {
      vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(230);
      await openScreen("/p/p1/motion");
      const tl = await timeline();
      await screen.findByRole("separator", { name: "Music row height" });
      // 230 less the ruler, Songs, Sections and the row that says which cameras aren't lined up: not all the cameras would lend
      await waitFor(() => expect(h(tl, "--master-lane-h")).toBe(`${230 - 24 - 28 - 24 - 28}px`));
    });

    it("Row height and ⌥ + wheel scale them all; Fit height fills the timeline; View puts them back", async () => {
      await openCuts();
      const tl = await timeline();
      await screen.findByRole("group", { name: "Cam 1 lane" });
      const slider = screen.getByRole("slider", { name: "Row height" }) as HTMLInputElement;
      const at = Number(slider.value);
      fireEvent.change(slider, { target: { value: "100" } });
      expect(h(tl, "--song-row-h")).toBe("112px");
      fireEvent.wheel(tl, { deltaY: 500, altKey: true });
      expect(Number(slider.value)).toBeLessThan(100);
      vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
      fireEvent.click(screen.getByRole("button", { name: "Fit height" }));
      const px = (v: string, def: number) => parseInt(h(tl, v) || String(def), 10);
      const cams = [...tl.querySelectorAll(".tl-lane")].map((_, i) => px(`--cam-h-${i}`, 28));
      expect(24 + 20 + px("--song-row-h", 28) + px("--part-row-h", 24) + px("--master-lane-h", 56) + px("--edit-lane-h", 32) + px("--motion-lane-h", 24) + cams.reduce((a, b) => a + b, 0)).toBe(400);
      openView();
      fireEvent.click(screen.getByRole("button", { name: "Reset row heights" }));
      expect(h(tl, "--song-row-h")).toBe("");
      expect(Number(slider.value)).toBeCloseTo(at, 6);
    });

    it("on a step without camera rows Music has their height; sizing it there saves its own height only", async () => {
      await openScreen();
      const tl = await timeline();
      // three cameras of 28 and their 20px line, less the one row that says what is wrong
      expect(h(tl, "--master-lane-h")).toBe("132px");
      dragGrip("Music", 10);
      fireEvent.pointerUp(grip("Music"), { clientY: 110, pointerId: 1 });
      expect(h(tl, "--master-lane-h")).toBe("142px");
      await waitFor(() => expect(JSON.parse(window.localStorage.getItem(LANES)!).rows.music).toBe(66));
      fireEvent.doubleClick(grip("Music"));
      expect(h(tl, "--master-lane-h")).toBe("132px");
      await waitFor(() => expect(JSON.parse(window.localStorage.getItem(LANES)!).rows.music).toBeUndefined());
    });
  });

  it("pinch or ⌘ + wheel zooms around the pointer; shift + wheel pans; a plain wheel scrolls the rows", async () => {
    await openCuts();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    const tracks = screen.getByTestId("tracks");
    const b = within(lane("Cam 1")).getByRole("button", { name: /GX010021/ });
    // a plain vertical wheel scrolls the rows: no zoom
    fireEvent.wheel(tracks, { deltaY: -200, clientX: 50 });
    expect(b).toHaveStyle({ left: "50px", width: "500px" });
    // pinch (ctrl + wheel) zooms with the pointer at the block's start (x = 50): it stays put while the block widens
    fireEvent.wheel(tracks, { deltaY: -40, clientX: 50, ctrlKey: true });
    const left = parseFloat(b.style.left);
    const width = parseFloat(b.style.width);
    expect(left).toBeCloseTo(50, 0);
    expect(width).toBeGreaterThan(500);
    fireEvent.wheel(tracks, { deltaY: 100, shiftKey: true });
    expect(parseFloat(b.style.left)).toBeLessThan(left);
  });

  it("a sideways swipe anywhere on the timeline pans it and is taken, so it never becomes the browser's Back", async () => {
    await openCuts();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    fireEvent.keyDown(window, { key: "=" });
    const b = within(lane("Cam 1")).getByRole("button", { name: /GX010021/ });
    const left = parseFloat(b.style.left);
    // over the row heads, not the tracks
    const head = screen.getByRole("region", { name: "Timeline" }).querySelector(".tl-heads")!;
    const swipe = new WheelEvent("wheel", { deltaX: 120, deltaY: 4, bubbles: true, cancelable: true });
    act(() => void head.dispatchEvent(swipe));
    expect(swipe.defaultPrevented).toBe(true);
    expect(parseFloat(b.style.left)).toBeLessThan(left);
    // mostly vertical with a little drift: still taken (the rows scroll without the drift)
    const tl = screen.getByRole("region", { name: "Timeline" });
    const drift = new WheelEvent("wheel", { deltaX: 3, deltaY: 60, bubbles: true, cancelable: true });
    act(() => void head.dispatchEvent(drift));
    expect(drift.defaultPrevented).toBe(true);
    expect(tl.scrollTop).toBe(60);
  });

  it("T speaks the timecode", async () => {
    await openScreen();
    await loaded();
    fireEvent.keyDown(window, { key: "t", code: "KeyT" });
    expect(screen.getByTestId("tl-live")).toHaveTextContent("00:00:00;00");
  });

  it("ignores keys while typing", async () => {
    await openScreen();
    await loaded();
    const input = document.createElement("input");
    document.body.appendChild(input);
    fireEvent.keyDown(input, { key: "End" });
    expect(masterAudio().currentTime).toBe(0);
    input.remove();
  });
});

describe("Timeline: states", () => {
  it("soft gate when recordings need attention, with a way to Sync", async () => {
    await openScreen();
    const notice = await screen.findByText(/1 needs a look · 1 needs lining up\./);
    expect(within(notice.closest(".notice") as HTMLElement).getByRole("link", { name: "Go to Sync" })).toHaveAttribute("href", "/p/p1/sync");
  });

  it("no soft gate when everything is synced", async () => {
    a.getProject.mockResolvedValue(project({ master_audio: { ...media("/m.wav"), duration_s: 2000 }, cameras: [cam("Cam 1", [rec("r1")], "c1")], sync: { r1: placed(0) } }));
    await openScreen();
    await loaded();
    expect(screen.queryByText(/needs? a look|needs? lining up/)).toBeNull();
  });

  it("master unset: says what to do, transport disabled", async () => {
    a.getProject.mockResolvedValue(set012({ master_audio: null, sync: {} }));
    await openScreen();
    expect(await screen.findByText("Add the music on Import. Everything lines up to it.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Play" })).toBeDisabled();
    expect(masterAudio()).toBeNull();
  });

  it("the project's drive goes while it plays: it stops, and doesn't go on by itself when the drive is back", async () => {
    await openScreen();
    await loaded();
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    expect(await screen.findByRole("button", { name: "Pause" })).toBeInTheDocument();
    const back = await a.getProject("p1");
    a.getProject.mockRejectedValue(new ApiError(404, "project_offline", ""));
    act(() => void window.dispatchEvent(new Event("focus")));
    await screen.findByRole("heading", { name: "Project folder is offline" });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Pause", hidden: true })).toBeNull());
    a.getProject.mockResolvedValue(back);
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByRole("button", { name: "Play" })).toBeInTheDocument();
  });

  it("master offline: play disabled and the transport says so; the waveform area is hatched", async () => {
    a.getProject.mockResolvedValue(set012({ master_offline: true, master_drive_away: true }));
    await openScreen();
    await loaded();
    expect(screen.getByRole("button", { name: "Play" })).toBeDisabled();
    expect(screen.getAllByText("The music is offline. Connect its drive.").length).toBeGreaterThan(0);
    expect(screen.getByTestId("master-lane")).toHaveClass("hatch-offline");
  });

  it("no cameras: invites adding footage; the master lane still renders", async () => {
    a.getProject.mockResolvedValue(set012({ cameras: [], sync: {} }));
    await openScreen();
    const empty = await screen.findByRole("heading", { name: "No footage yet" });
    expect(empty.closest('[role="status"]')).not.toBeNull();
    // above the transport
    expect(empty.compareDocumentPosition(screen.getByRole("timer")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to Import" })).toHaveAttribute("href", "/p/p1/import");
    expect(screen.getByTestId("master-lane")).toBeInTheDocument();
  });

  it.each(["cuts", "motion", "colour", "export"])("no cameras on %s: its panel says to add one, once, with the way there", async (step) => {
    a.getProject.mockResolvedValue(set012({ cameras: [], sync: {} }));
    await openScreen(`/p/p1/${step}`);
    expect(await screen.findByRole("heading", { name: "Add a camera first" })).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Go to Import" })).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "No footage yet" })).toBeNull();
    expect(screen.getByTestId("master-lane")).toBeInTheDocument();
  });

  it("the skeleton is the screen's shape: every row the step will show, and its panel", async () => {
    a.getProject.mockReturnValue(new Promise(() => {}));
    window.sessionStorage.setItem(cameraCountKey("p1"), "3");
    const rows = () => [...document.querySelectorAll<HTMLElement>("[data-sk]")].map((r) => r.dataset.sk);
    const tall = () => [...document.querySelectorAll<HTMLElement>("[data-sk]")].reduce((n, r) => n + parseInt(r.style.height, 10), 0);
    const { unmount } = await openCuts();
    expect(rows()).toEqual(["songs", "sections", "music", "cuts", "motion", "cameras", "camera-0", "camera-1", "camera-2"]);
    expect(document.querySelector(".tl-skeleton .side-panel")).not.toBeNull();
    const onCuts = tall();
    unmount();
    renderScreen("/p/p1/motion");
    expect(rows()).toEqual(["songs", "sections", "music", "cuts", "motion"]);
    expect(tall()).toBe(onCuts); // the picture above it doesn't move from step to step
    await quiet();
    window.sessionStorage.removeItem(cameraCountKey("p1"));
  });

  it("loading: skeleton grid and lanes, transport not yet there", async () => {
    let resolve: (p: Project) => void = () => {};
    a.getProject.mockReturnValue(new Promise((r) => (resolve = r)));
    await openCuts();
    expect(document.querySelector(".tl-skeleton")).not.toBeNull();
    await act(async () => resolve(set012()));
    expect(await screen.findByRole("group", { name: "Cam 1 lane" })).toBeInTheDocument();
  });

  it("a refetch that lands a sync result moves a camera onto the timeline", async () => {
    await openCuts();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r4: placed(300) } }));
    await act(async () => emit({ type: "project_changed", project_id: "p1" }));
    await waitFor(() => expect(within(lane("Cam 3")).getAllByRole("button", { name: /GX010051/ })).toHaveLength(1));
  });
});

describe("Timeline: camera pre-roll and tail (virtual clock)", () => {
  // Cam 1 starts 60 s before the master and ends 60 s after it: extent -60..2060 over 1000 px (2.12 s/px)
  const prePost = () =>
    project({
      master_audio: { ...media("/m.wav"), duration_s: 2000 },
      cameras: [cam("Cam 1", [rec("r1", { files: ["/x/GX010021.MP4"], duration_s: 2120 })], "c1")],
      sync: { r1: placed(-60) },
    });

  it("the playhead reaches footage before master 0, with a negative timecode; the master stays put", async () => {
    a.getProject.mockResolvedValue(prePost());
    await openScreen();
    await loaded();
    fireEvent.keyDown(window, { key: "Home" });
    expect(readout()).toHaveTextContent(`${MINUS}${formatTimecode(60, FPS)}`);
    expect(playhead()).toHaveAttribute("aria-valuemin", "-60");
    const v1 = document.querySelector("video") as HTMLVideoElement;
    expect(v1.currentTime).toBeCloseTo(0);
    expect(masterAudio().currentTime).toBe(0);
  });

  it("⇧Home / ⇧End go to the master's ends, End to the extent's end", async () => {
    a.getProject.mockResolvedValue(prePost());
    await openScreen();
    await loaded();
    fireEvent.keyDown(window, { key: "End" });
    expect(readout()).toHaveTextContent(formatTimecode(2060, FPS));
    fireEvent.keyDown(window, { key: "End", shiftKey: true });
    expect(masterAudio().currentTime).toBeCloseTo(2000);
    fireEvent.keyDown(window, { key: "Home", shiftKey: true });
    expect(masterAudio().currentTime).toBe(0);
    expect(readout()).toHaveTextContent("00:00:00;00");
  });

  it("↑ lands on the camera's real first frame", async () => {
    a.getProject.mockResolvedValue(prePost());
    await openScreen();
    await loaded();
    fireEvent.keyDown(window, { key: "ArrowUp" });
    expect(readout()).toHaveTextContent(`${MINUS}${formatTimecode(60, FPS)}`);
  });

  it("dims the ruler and master lane outside the master", async () => {
    a.getProject.mockResolvedValue(prePost());
    await openScreen();
    await loaded();
    const pre = screen.getByTestId("master-lane").querySelector(".outside-master") as HTMLElement;
    expect(pre).not.toBeNull();
    expect(parseFloat(pre.style.width)).toBeCloseTo((60 / 2120) * 1000, 0);
  });
});

describe("Timeline: followers are not jolted by re-renders", () => {
  it("a job event (lanes recomputed) does not seek the cameras; a sync change does", async () => {
    await openScreen();
    await loaded();
    fireEvent.pointerDown(screen.getByTestId("tracks"), { clientX: 300, pointerId: 1 }); // 600 s
    fireEvent.pointerUp(window, { clientX: 300, pointerId: 1 });
    const v1 = document.querySelector('video[aria-label="Cam 1, Wide"]') as HTMLVideoElement;
    expect(v1.currentTime).toBeCloseTo(500);
    v1.currentTime = 123; // as if the browser drifted: only a real change may move it
    await act(async () => emit({ type: "job", job: job("jx", { kind: "proxy", target: "r2", status: "running", progress: 0.3 }) }));
    await act(async () => emit({ type: "job", job: job("jx", { kind: "proxy", target: "r2", status: "running", progress: 0.4 }) }));
    expect(v1.currentTime).toBe(123);
    // a nudge on Cam 1 lands: Cam 1 is put back on its (new) frame
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r1: placed(100, { nudge_s: 0.5 }) } }));
    await act(async () => emit({ type: "project_changed", project_id: "p1" }));
    await waitFor(() => expect(v1.currentTime).toBeCloseTo(499.5));
  });

  it("job and project updates while playing never seek the master audio", async () => {
    await openScreen();
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    const el = masterAudio();
    let writes = 0;
    let v = el.currentTime;
    Object.defineProperty(el, "currentTime", {
      get: () => v,
      set: (x: number) => {
        writes++;
        v = x;
      },
      configurable: true,
    });
    await act(async () => emit({ type: "job", job: job("jy", { kind: "proxy", target: "r2", status: "running", progress: 0.1 }) }));
    await act(async () => emit({ type: "job", job: job("jy", { kind: "proxy", target: "r2", status: "running", progress: 0.2 }) }));
    a.getProject.mockResolvedValue(set012());
    await act(async () => emit({ type: "project_changed", project_id: "p1" }));
    expect(writes).toBe(0);
    expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument();
  });

  it("a master that refuses to play stops playback and says so", async () => {
    play.mockImplementation(() => Promise.reject(new Error("NotAllowedError")));
    await openScreen();
    await loaded();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Play" }));
    });
    expect(await screen.findByText("Couldn't play the music. Press Play to try again.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Play" })).toBeEnabled();
  });

  it("a removed recording's media is released", async () => {
    await openScreen();
    await loaded();
    const v2 = document.querySelector('video[aria-label="Cam 2, DJ face"]') as HTMLVideoElement;
    const load = vi.spyOn(v2, "load");
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r2: sync("manual_required", 0) } }));
    await act(async () => emit({ type: "project_changed", project_id: "p1" }));
    await waitFor(() => expect(load).toHaveBeenCalled());
    expect(v2.getAttribute("src")).toBeNull();
  });
});

describe("Timeline: deep zoom and follow", () => {
  it("frame gridlines with drop-frame ;FF labels below 10 s of view", async () => {
    await openScreen();
    await loaded();
    for (let i = 0; i < 10; i++) fireEvent.keyDown(window, { key: "=" }); // 2000 s / 1024 ≈ 2 s
    const ruler = screen.getByTestId("ruler");
    expect(within(ruler).getAllByText(/^;\d\d$/).length).toBeGreaterThan(0);
    expect(ruler.querySelectorAll(".frame-line").length).toBeGreaterThan(50);
  });

  it("panned away while playing: a Playhead pill at the edge it left through brings the view back", async () => {
    await openCuts();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    const pill = () => screen.queryByRole("button", { name: "Go to the playhead" });
    fireEvent.keyDown(window, { key: "=" });
    fireEvent.wheel(screen.getByTestId("tracks"), { deltaX: 300 });
    expect(pill()).toBeNull(); // paused: he is only looking around
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    await screen.findByRole("button", { name: "Pause" });
    fireEvent.wheel(screen.getByTestId("tracks"), { deltaX: 300 });
    expect(pill()).toHaveClass("left");
    expect(pill()).toHaveTextContent("Playhead");
    fireEvent.click(pill()!);
    expect(pill()).toBeNull();
    // the view came back to the playhead (0 s): Cam 1's block (100 s) is at 100 px again
    expect(within(lane("Cam 1")).getByRole("button", { name: /GX010021/ })).toHaveStyle({ left: "100px" });
  });

  it("the zoom slider moves with the keys, and Fit width shows the whole set", async () => {
    await openScreen();
    await loaded();
    const slider = screen.getByRole("slider", { name: "Zoom in time" }) as HTMLInputElement;
    const seen = () => document.querySelector(".transport-zoom")!.getAttribute("data-visible-s");
    expect(seen()).toBe("2000.0");
    fireEvent.keyDown(window, { key: "=" });
    expect(seen()).toBe("1000.0");
    expect(Number(slider.value)).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Fit width" }));
    expect(seen()).toBe("2000.0");
    expect(Number(slider.value)).toBe(0);
  });
});

describe("Timeline: step from the step bar", () => {
  beforeEach(() => {
    // the panels beside the video: give them an (empty) edit and an empty clip list
    a.getEdit.mockResolvedValue({ status: "none", edit: null, settings: { energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] }, effects: FX, footage: {}, blocked_reason: null, warning: null });
    vi.spyOn(api, "getClips").mockResolvedValue({ clips: [] });
  });
  it("each step route renders the Timeline with its own panel: Drops, Edit controls (Cuts), Motion controls, Clips", async () => {
    const { unmount: off } = await openScreen("/p/p1/drops");
    expect(await screen.findByRole("region", { name: "Drops" })).toBeInTheDocument();
    expect(screen.getByTestId("tracks")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Edit controls" })).toBeNull(); // the panel beside the video belongs to Cuts, Motion and Clips
    off();
    for (const [step, panel] of [["cuts", "Edit controls"], ["motion", "Motion controls"], ["clips", "Clips"]]) {
      const { unmount } = await openScreen(`/p/p1/${step}`);
      expect(await screen.findByRole("region", { name: panel })).toBeInTheDocument();
      // Clips is a page of its own: the set's timeline is not on it
      expect(!!screen.queryByTestId("tracks")).toBe(step !== "clips");
      unmount();
    }
  });

  it("an old ?step=clips link opens the Clips step; /timeline opens Drops", async () => {
    const { unmount } = await openScreen("/p/p1/timeline?step=clips");
    expect(await screen.findByRole("region", { name: "Clips" })).toBeInTheDocument();
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/clips");
    unmount();
    await openScreen("/p/p1/timeline");
    expect(await screen.findByRole("region", { name: "Drops" })).toBeInTheDocument();
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/drops");
  });

  it("switching steps keeps the same screen: the edit is loaded once and the playhead stays", async () => {
    await openScreen("/p/p1/drops");
    await screen.findByRole("region", { name: "Drops" });
    fireEvent.keyDown(window, { key: "End" });
    const audio = masterAudio();
    expect(audio.currentTime).toBeCloseTo(2000);
    const loads = a.getEdit.mock.calls.length;
    for (const name of ["Cuts", "Motion", "Clips", "Drops"]) {
      fireEvent.click(screen.getByRole("link", { name }));
      await waitFor(() => expect(screen.getByRole("link", { name })).toHaveAttribute("aria-current", "page"));
    }
    fireEvent.keyDown(window, { code: "Digit5", key: "∞", altKey: true });
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/motion"));
    expect(a.getEdit.mock.calls.length).toBe(loads);
    expect(masterAudio()).toBe(audio);
    expect(audio.currentTime).toBeCloseTo(2000);
  });

  it("⇧C from Clips goes back to the last other step (Drops by default); ⌥8 then shows Clips again", async () => {
    await openScreen("/p/p1/clips");
    expect(await screen.findByRole("region", { name: "Clips" })).toBeInTheDocument();
    fireEvent.keyDown(window, { code: "KeyC", key: "C", shiftKey: true });
    expect(await screen.findByRole("region", { name: "Drops" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/drops"));
    expect(screen.getByRole("link", { name: "Drops" })).toHaveAttribute("aria-current", "page");
    fireEvent.keyDown(window, { code: "Digit8", key: "8", altKey: true });
    expect(await screen.findByRole("region", { name: "Clips" })).toBeInTheDocument();
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/clips");
  });

  it("⇧C goes to /clips and back to the step you were on; focus moves into the panel shown", async () => {
    await openScreen("/p/p1/cuts");
    await screen.findByRole("region", { name: "Edit controls" });
    fireEvent.keyDown(window, { code: "KeyC", key: "C", shiftKey: true });
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/clips"));
    await waitFor(() => expect(screen.getByRole("region", { name: "Clips" })).toHaveFocus());
    fireEvent.keyDown(window, { code: "KeyC", key: "C", shiftKey: true });
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/cuts"));
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Edit controls" })).getByRole("heading", { name: "Cuts" })).toHaveFocus());
    // Motion from the step bar, then Clips and back: Motion
    fireEvent.click(screen.getByRole("link", { name: "Motion" }));
    await screen.findByRole("region", { name: "Motion controls" });
    fireEvent.keyDown(window, { code: "KeyC", key: "C", shiftKey: true });
    await screen.findByRole("region", { name: "Clips" });
    fireEvent.keyDown(window, { code: "KeyC", key: "C", shiftKey: true });
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/motion"));
  });

  it("clicking Clips in the step bar while on the Timeline shows the Clips panel", async () => {
    await openScreen("/p/p1/drops");
    expect(await screen.findByRole("region", { name: "Drops" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Clips" }));
    expect(await screen.findByRole("region", { name: "Clips" })).toBeInTheDocument();
  });
});

describe("Timeline: the same rows on every step", () => {
  beforeEach(() => {
    a.getEdit.mockResolvedValue({ status: "none", edit: null, settings: { energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] }, effects: FX, footage: {}, blocked_reason: null, warning: null });
    vi.spyOn(api, "getClips").mockResolvedValue({ clips: [] });
  });
  const track = (row: string) => screen.getByTestId("tracks").querySelector(`[data-row="${row}"]`) as HTMLElement;
  const headOf = (row: string) => document.querySelector(`.tl-heads [data-row="${row}"]`) as HTMLElement;
  const look = (row: string) => [track(row).dataset.lit, headOf(row).dataset.lit];

  it("each step lights its rows and only dims the others; heads match their tracks", async () => {
    const lit: Record<string, string[]> = {
      drops: ["sections", "music"],
      cuts: ["sections", "music", "cuts", "cameras"],
      motion: ["sections", "music", "motion"],
      export: ["music"],
    };
    for (const [step, on] of Object.entries(lit)) {
      const { unmount } = await openScreen(`/p/p1/${step}`);
      await screen.findAllByText("No cuts yet"); // the Cuts row (and, on Cuts, the header too)
      for (const row of ["sections", "music", "cuts", "motion"]) {
        const want = String(on.includes(row));
        expect([step, row, ...look(row)]).toEqual([step, row, want, want]);
      }
      unmount();
    }
  });

  it("off Cuts, and on Cuts before there are cuts, one row says what is wrong with the cameras", async () => {
    for (const step of ["drops", "cuts", "motion", "export"]) {
      const { unmount } = await openScreen(`/p/p1/${step}`);
      await screen.findAllByText(/^No cuts yet/);
      expect(screen.queryByRole("group", { name: "Cam 1 lane" })).toBeNull();
      const row = screen.getByRole("group", { name: "Camera problems" });
      expect(row).toHaveTextContent("2 cameras are missing");
      expect(row.querySelector("[title]")).toHaveAttribute("title", expect.stringContaining("Cam 1 started filming at 1:40"));
      expect(screen.getByRole("link", { name: "Line up Cam 3 by hand" })).toHaveAttribute("href", "/p/p1/sync?rec=r4");
      unmount();
    }
  });

  it("a problem's line too long for its room gives way to the camera's name, whole in the tooltip", async () => {
    const name = "POCKET 3 behind the decks stage left at the back";
    a.getProject.mockResolvedValue(set012({ cameras: [cam(name, [rec("r1", { duration_s: 1000 }), rec("r2", { duration_s: 900 })], "c1")], sync: { r1: placed(-10), r2: placed(1150) } }));
    await openScreen("/p/p1/drops");
    await screen.findAllByText(/^No cuts yet/);
    const row = screen.getByRole("group", { name: "Camera problems" });
    expect(row.querySelector(".cam-problem-text")).toHaveTextContent(new RegExp(`^${name}$`));
    expect(row.querySelector("[title]")).toHaveAttribute("title", `${name} stopped filming, 16:30 to 19:10`);
  });

  it("nothing wrong: no camera row at all off Cuts", async () => {
    const whole = (id: string) => rec(id, { files: [`/x/${id}.MP4`], duration_s: 2100 });
    a.getProject.mockResolvedValue(set012({ cameras: [cam("Cam 1", [whole("r1")], "c1"), cam("Cam 2", [whole("r2")], "c2")], sync: { r1: placed(-50), r2: placed(-20) } }));
    await openScreen("/p/p1/drops");
    await screen.findAllByText(/^No cuts yet/);
    expect(screen.queryByRole("group", { name: "Camera problems" })).toBeNull();
    expect(screen.getByRole("region", { name: "Timeline" }).style.getPropertyValue("--master-lane-h")).toBe("132px"); // 56 + 20 + 2 x 28
  });

  it("on Cuts a camera's row is colored where the video uses it, and pointing at another cut offers that camera", async () => {
    const patch = vi.spyOn(api, "patchShots").mockReturnValue(new Promise(() => {}));
    await openCuts();
    const row = await screen.findByRole("group", { name: "Cam 1 lane" });
    const used = [...row.querySelectorAll<HTMLElement>(".cam-use")].map((e) => [e.style.left, e.style.width]);
    expect(used).toEqual([["50px", "250px"]]); // two cuts side by side
    fireEvent.pointerMove(row, { clientX: 100 });
    expect(within(row).queryByRole("button", { name: "Use Cam 1" })).toBeNull(); // already in this cut
    const other = lane("Cam 2");
    fireEvent.pointerMove(other, { clientX: 100 });
    // a plain click there only moves the playhead
    fireEvent.pointerDown(other, { clientX: 100, button: 0, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 100, pointerId: 1 });
    expect(masterAudio().currentTime).toBeCloseTo(200);
    expect(patch).not.toHaveBeenCalled();
    const at = masterAudio().currentTime;
    fireEvent.pointerDown(within(other).getByRole("button", { name: "Use Cam 2" }), { clientX: 60, button: 0, pointerId: 1 });
    fireEvent.click(within(other).getByRole("button", { name: "Use Cam 2" }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(patch.mock.calls[0])).toContain('"c2"');
    expect(masterAudio().currentTime).toBe(at);
    // while that is being saved, nothing more is offered
    fireEvent.pointerMove(row, { clientX: 700 });
    fireEvent.pointerMove(lane("Cam 2"), { clientX: 200 });
    expect(screen.queryByRole("button", { name: /^Use Cam/ })).toBeNull();
  });

  it("no offer where the camera has no footage, or the cuts are too small to point at", async () => {
    await openCuts();
    const row = await screen.findByRole("group", { name: "Cam 1 lane" });
    fireEvent.pointerMove(row, { clientX: 700 }); // 1400 s: Cam 1 stopped at 1100
    expect(within(row).queryByRole("button", { name: /^Use/ })).toBeNull();
    expect(row.querySelectorAll(".cam-gap")).toHaveLength(2);
  });

  it("drop lines run through Music and Cuts only", async () => {
    a.getAnalysis.mockResolvedValue(ready());
    await openScreen("/p/p1/cuts");
    await screen.findByRole("button", { name: /^Drop 1, Song 1/ });
    await waitFor(() => expect(track("music").querySelectorAll(".drop-line").length).toBeGreaterThan(0));
    for (const row of ["motion", "cameras"]) expect(track(row).querySelectorAll(".drop-line")).toHaveLength(0);
  });

  it("an edit that fails to load says so with Try again on the Drops step too", async () => {
    a.getEdit.mockRejectedValue(new ApiError(500, "boom"));
    await openScreen("/p/p1/drops");
    const head = await screen.findByTestId("edit-head");
    await waitFor(() => expect(head).toHaveTextContent("Couldn't load your cuts."));
    expect(within(head).getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("cuts without Motion say so in the Motion row", async () => {
    const shot: Shot = { start: 100, end: 200, camera_id: "c1", recording_id: "r1", locked: false, part_id: null, cut: "beat", alive: 0.5, flags: [], effects: [] };
    const settings: EditSettings = { energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] };
    const edit: Edit = { schema_version: 1, created_at: "2026-01-01T00:00:00Z", seed: 1, inputs_hash: "h", settings, shots: [shot], stats: { alive: 50, shots: 1, median_shot_beats: 8, shares: [] }, notes: [] };
    a.getEdit.mockResolvedValue({ status: "ready", edit, settings, effects: FX, footage: {}, blocked_reason: null, warning: null });
    await openScreen("/p/p1/motion");
    expect(await screen.findByText("No Motion on these cuts")).toBeInTheDocument();
  });

  it("the Motion row sits under the Cuts row and says when there are no cuts", async () => {
    await openScreen("/p/p1/motion");
    const row = await screen.findByRole("group", { name: "Motion" });
    expect(row).toHaveTextContent("No cuts yet");
    const rows = [...screen.getByTestId("tracks").querySelectorAll("[data-row]")].map((e) => (e as HTMLElement).dataset.row);
    expect(rows.indexOf("motion")).toBe(rows.indexOf("cuts") + 1);
  });

  it("switching steps keeps playback, the playhead, the zoom and the undo history", async () => {
    a.getAnalysis.mockResolvedValue(ready());
    vi.spyOn(api, "patchOverrides").mockResolvedValue(ready());
    await openScreen("/p/p1/drops");
    await screen.findByRole("button", { name: /^Drop 1, Song 1/ });
    // an undoable song-map edit: Drop 1 one bar later
    fireEvent.click(within(screen.getByTestId("parts-row")).getByRole("button", { name: /^Drop 1, Song 1/ }));
    fireEvent.keyDown(window, { key: "ArrowRight", code: "ArrowRight", altKey: true });
    await waitFor(() => expect(api.patchOverrides).toHaveBeenCalledTimes(1));
    const undo = await screen.findByRole("button", { name: "Undo" });
    await waitFor(() => expect(undo).toBeEnabled());
    const undoTitle = undo.getAttribute("title");
    fireEvent.keyDown(window, { key: "=", code: "Equal" });
    const zoomNow = () => document.querySelector(".transport-zoom")!.getAttribute("data-visible-s");
    const zoomed = zoomNow();
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    expect(await screen.findByRole("button", { name: "Pause" })).toBeInTheDocument();
    const audio = masterAudio();
    const at = Number(playhead().getAttribute("aria-valuenow"));
    // with a map, the Drops link carries its count ("Drops, 4 to check")
    for (const name of ["Cuts", "Motion", "Export", /^Drops/]) {
      fireEvent.click(screen.getByRole("link", { name }));
      await waitFor(() => expect(screen.getByRole("link", { name })).toHaveAttribute("aria-current", "page"));
      expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument();
      expect(masterAudio()).toBe(audio);
      expect(zoomNow()).toBe(zoomed);
      expect(Number(playhead().getAttribute("aria-valuenow"))).toBeCloseTo(at, 0);
      expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled();
      expect(screen.getByRole("button", { name: "Undo" })).toHaveAttribute("title", undoTitle);
    }
    // the Clips page has no timeline: playback stops there, and the rest is as it was on the way back
    fireEvent.click(screen.getByRole("link", { name: "Clips" }));
    await waitFor(() => expect(screen.queryByTestId("tracks")).toBeNull());
    fireEvent.click(screen.getByRole("link", { name: /^Drops/ }));
    expect(await screen.findByRole("button", { name: "Play" })).toBeInTheDocument();
    expect(zoomNow()).toBe(zoomed);
    expect(Number(playhead().getAttribute("aria-valuenow"))).toBeCloseTo(at, 0);
    expect(screen.getByRole("button", { name: "Undo" })).toHaveAttribute("title", undoTitle);
  });
});

describe("Timeline: Undo and Redo on the transport", () => {
  beforeEach(() => {
    a.getAnalysis.mockResolvedValue(ready());
    vi.spyOn(api, "patchOverrides").mockResolvedValue(ready());
  });
  const editDrop1 = async () => {
    await screen.findByRole("button", { name: /^Drop 1, Song 1/ });
    fireEvent.click(within(screen.getByTestId("parts-row")).getByRole("button", { name: /^Drop 1, Song 1/ }));
    fireEvent.keyDown(window, { key: "ArrowRight", code: "ArrowRight", altKey: true });
    await waitFor(() => expect(api.patchOverrides).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled());
  };

  it("both are there and disabled, with the reason, when there is nothing to undo or redo", async () => {
    await openScreen();
    await screen.findByRole("button", { name: /^Drop 1, Song 1/ });
    expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Undo" })).toHaveAttribute("title", "Nothing to undo");
    expect(screen.getByRole("button", { name: "Redo" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Redo" })).toHaveAttribute("title", "Nothing to redo");
    expect(screen.getByRole("button", { name: "Undo" })).toHaveAccessibleDescription("Nothing to undo");
    expect(screen.getByRole("button", { name: "Redo" })).toHaveAccessibleDescription("Nothing to redo");
  });

  it("the Undo button does what ⌘Z does, and Redo what ⇧⌘Z does; the title says what", async () => {
    const { unmount } = await openScreen();
    await editDrop1();
    fireEvent.keyDown(window, { key: "z", code: "KeyZ", metaKey: true });
    await waitFor(() => expect(api.patchOverrides).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("button", { name: "Redo" })).toBeEnabled());
    fireEvent.keyDown(window, { key: "z", code: "KeyZ", metaKey: true, shiftKey: true });
    await waitFor(() => expect(api.patchOverrides).toHaveBeenCalledTimes(3));
    const [, undoByKey, redoByKey] = vi.mocked(api.patchOverrides).mock.calls;
    unmount();
    vi.mocked(api.patchOverrides).mockClear();

    await openScreen();
    await editDrop1();
    const undo = screen.getByRole("button", { name: "Undo" });
    expect(undo.getAttribute("title")).toMatch(/^Undo ./);
    fireEvent.click(undo);
    await waitFor(() => expect(api.patchOverrides).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.patchOverrides).mock.calls[1]).toEqual(undoByKey);
    const redo = await screen.findByRole("button", { name: "Redo" });
    await waitFor(() => expect(redo).toBeEnabled());
    expect(redo.getAttribute("title")).toMatch(/^Redo ./);
    fireEvent.click(redo);
    await waitFor(() => expect(api.patchOverrides).toHaveBeenCalledTimes(3));
    expect(vi.mocked(api.patchOverrides).mock.calls[2]).toEqual(redoByKey);
  });
});

describe("Timeline: the View menu on the transport", () => {
  beforeEach(() => a.getAnalysis.mockResolvedValue(ready()));
  const parts = () => screen.getByTestId("parts-row");

  it("Possible drops (n) is off at first; on, it draws the possible drops", async () => {
    await openScreen();
    await screen.findByRole("button", { name: /^Drop 1, Song 1/ });
    expect(viewIsOn("Possible drops (1)")).toBe(false);
    expect(parts().querySelector(".drop-flag.possible")).toBeNull();
    toggleView("Possible drops (1)");
    expect(viewIsOn("Possible drops (1)")).toBe(true);
    expect(parts().querySelector(".drop-flag.possible")).not.toBeNull();
    expect(within(parts()).getByRole("button", { name: /^Drop 1, Song 1/ })).toBeInTheDocument(); // drops are always drawn
    toggleView("Possible drops (1)");
    expect(parts().querySelector(".drop-flag.possible")).toBeNull();
  });

  it("Beat warnings is off at first; on, it draws the beat unsure and bar start unsure marks", async () => {
    await openScreen();
    await screen.findByRole("button", { name: /^Drop 1, Song 1/ });
    expect(viewIsOn("Beat warnings")).toBe(false);
    expect(within(parts()).queryByRole("button", { name: /^Beat unsure/ })).toBeNull();
    toggleView("Beat warnings");
    expect(within(parts()).getByRole("button", { name: /^Beat unsure/ })).toBeInTheDocument();
    expect(within(parts()).getByRole("button", { name: /^Bar start unsure/ })).toBeInTheDocument();
  });

  it("the toggles are there on every step", async () => {
    a.getEdit.mockResolvedValue({ status: "none", edit: null, settings: { energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] }, effects: FX, footage: {}, blocked_reason: null, warning: null });
    vi.spyOn(api, "getClips").mockResolvedValue({ clips: [] });
    for (const step of ["drops", "cuts", "motion"]) {
      const { unmount } = render(
        <MemoryRouter initialEntries={[`/p/p1/${step}`]}>
          <App />
        </MemoryRouter>,
      );
      expect(await screen.findByRole("button", { name: "Undo" })).toBeInTheDocument();
      const view = openView();
      expect(view.getByRole("switch", { name: /^Possible drops/ })).toBeInTheDocument();
      expect(view.getByRole("switch", { name: "Beat warnings" })).toBeInTheDocument();
      unmount();
    }
  });
});

describe("Timeline: Cuts, Motion and Clips panels and strips", () => {
  const settings: EditSettings = { energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] };
  const shot = (start: number, end: number, camera_id: string): Shot => ({
    start, end, camera_id, recording_id: camera_id === "c1" ? "r1" : "r2", locked: false, part_id: null, cut: "beat", alive: 0.5, flags: [], effects: [],
  });
  const SHOTS = [shot(100, 300, "c1"), shot(300, 410, "c2"), shot(410, 500, "c1"), shot(500, 550, "c2")];
  const edit: Edit = { schema_version: 1, created_at: "2026-01-01T00:00:00Z", seed: 1, inputs_hash: "h", settings, shots: SHOTS, stats: { alive: 50, shots: 4, median_shot_beats: 8, shares: [] }, notes: [] };
  const withEdit = () => a.getEdit.mockResolvedValue({ status: "ready", edit, settings, effects: FX, footage: {}, blocked_reason: null, warning: null });
  const noEdit = () => a.getEdit.mockResolvedValue({ status: "none", edit: null, settings, effects: FX, footage: {}, blocked_reason: null, warning: null });
  const exportView = (o: Partial<ExportView> = {}): ExportView => ({
    ...EXPORT_VIEW, status: "ready", blocked_reason: null,
    settings: EXPORT_SETTINGS,
    effective: { lead_s: 15, tail_s: 15, start: 85, end: 1915, lead_clamped: false, tail_clamped: false },
    limits: { lead_min: 1, lead_max: 50, tail_min: 1, tail_max: 50 },
    music: [100, 1900],
    cameras: [{ camera_id: "c1", label: "Cam 1", has_sound: true, lead_max_s: 50, tail_max_s: 50 }],
    room_camera_id: "c1", last_export: null, done: false, chapters: null, crowd: null, colour: { on: false, reference_id: null, cameras: [] }, ...o,
  });
  let getExport: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    a.getAnalysis.mockResolvedValue(ready());
    vi.spyOn(api, "getClips").mockResolvedValue({ clips: [] });
    getExport = vi.spyOn(api, "getExport").mockResolvedValue(exportView());
  });
  /** the panel's first line: what is true now */
  const strip = () => screen.getByRole("region", { name: "Status" });
  /** the way forward, at the app bar's right */
  const next = () => screen.getByRole("button", { name: /^Next: / });
  const primaries = () => document.querySelectorAll(".btn.primary");

  it("Color: Auto grade is the only white button until it has been used", async () => {
    withEdit();
    vi.spyOn(colourApi, "get").mockResolvedValue({ cameras: [], profiles: [], looks: [], look: { name: "natural", strength: 100 }, match: { on: false, curves: {} }, grade: { all: NEW_GRADE, cameras: {}, looks: {} }, files: [], live: {}, auto: { available: true, done: null } } as never);
    await openScreen("/p/p1/colour");
    expect(await screen.findByRole("button", { name: "Auto grade" })).toHaveClass("primary");
    expect(next()).toHaveTextContent("Next: Export");
    expect(primaries()).toHaveLength(1);
  });

  it("Color: keys up to 9 pick the camera to grade, and never change a cut", async () => {
    withEdit();
    const more = Array.from({ length: 9 }, (_, i) => cam(`Cam ${i + 1}`, [rec(`r${i + 1}`)], `c${i + 1}`));
    a.getProject.mockResolvedValue(set012({ cameras: more }));
    const patch = vi.spyOn(api, "patchShots").mockResolvedValue({} as never);
    vi.spyOn(colourApi, "get").mockResolvedValue({ cameras: [], profiles: [], looks: [], look: { name: "natural", strength: 100 }, match: { on: false, curves: {} }, grade: { all: NEW_GRADE, cameras: {}, looks: {} }, files: [], live: {} } as never);
    await openScreen("/p/p1/colour");
    await screen.findByRole("region", { name: "Color" });
    const cams = within(screen.getByRole("group", { name: "Cameras" })).getAllByRole("button");
    fireEvent.keyDown(window, { code: "Digit9", key: "9" });
    expect(cams[8]).toHaveAttribute("aria-pressed", "true");
    expect(patch).not.toHaveBeenCalled();
    await quiet();
  });

  it("Color: the scopes, every camera and Before / After round the picture; a tile, or its number, is the camera graded; Next: Export", async () => {
    withEdit();
    vi.spyOn(colourApi, "get").mockResolvedValue({ cameras: [], profiles: [], looks: [], look: { name: "natural", strength: 100 }, match: { on: false, curves: {} }, grade: { all: NEW_GRADE, cameras: {}, looks: {} }, files: [], live: {} } as never);
    await openScreen("/p/p1/colour");
    const panel = await screen.findByRole("region", { name: "Color" });
    expect(screen.getByRole("radiogroup", { name: "Scope" })).toBeInTheDocument();
    const cams = within(screen.getByRole("group", { name: "Cameras" })).getAllByRole("button");
    expect(cams.length).toBeGreaterThan(1);
    fireEvent.click(cams[1]);
    expect(cams[1]).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(within(panel).getByRole("radio", { name: "Camera" })).toBeChecked());
    fireEvent.keyDown(window, { code: "Digit1", key: "1" });
    expect(cams[0]).toHaveAttribute("aria-pressed", "true");
    // Before, while B is held
    const compare = within(screen.getByRole("radiogroup", { name: "Compare" }));
    fireEvent.keyDown(window, { code: "KeyB", key: "b" });
    expect(compare.getByRole("radio", { name: "Before" })).toBeChecked();
    fireEvent.keyUp(window, { code: "KeyB", key: "b" });
    expect(compare.getByRole("radio", { name: "After" })).toBeChecked();
    // and nothing else: with a part selected it would move that part's beat 1 on the other steps
    const patch = vi.spyOn(api, "patchOverrides").mockResolvedValue(ready());
    fireEvent.pointerDown(screen.getByTestId("parts-row"), { clientX: 175, pointerId: 1, button: 0 });
    await screen.findByText(/^Build · /);
    fireEvent.keyDown(window, { code: "KeyB", key: "b" });
    fireEvent.keyUp(window, { code: "KeyB", key: "b" });
    expect(patch).not.toHaveBeenCalled();
    expect(next()).toHaveTextContent("Next: Export");
    expect(primaries()).toHaveLength(1);
    // from the rows' end of the page, one press to the panel
    fireEvent.click(screen.getByRole("link", { name: "Skip to the panel" }));
    expect(within(panel).getByRole("heading", { name: "Color" })).toHaveFocus();
    // the cuts are not changed from here
    expect(screen.queryByRole("radiogroup", { name: "Video view" })).toBeNull();
    fireEvent.click(next());
    await waitFor(() => expect(screen.queryByRole("radiogroup", { name: "Scope" })).toBeNull());
  });

  it("Export: the panel beside the video with Save MP4 as the one accent; the strip says what to do", async () => {
    withEdit();
    await openScreen("/p/p1/export");
    const panel = await screen.findByRole("region", { name: "Export" });
    const go = await within(panel).findByRole("button", { name: "Save MP4" });
    expect(go).toHaveClass("primary");
    expect(strip()).toHaveTextContent("Set the start, end and room sound, then save");
    expect(strip()).toHaveTextContent("The picture fades up from black and the room sound rises, then hands over to your music.");
    // the next step, plain (audit U20): the panel's Save MP4 stays the one accent
    expect(next()).toHaveTextContent("Next: Clips");
    expect(next()).not.toHaveClass("primary");
    expect(primaries()).toHaveLength(1);
  });

  it("Export: with the song map out of date beside it, Save MP4 stays the one accent; Re-run analysis is plain", async () => {
    withEdit();
    a.getAnalysis.mockResolvedValue({ ...ready(), status: "stale" });
    await openScreen("/p/p1/export");
    const panel = await screen.findByRole("region", { name: "Export" });
    expect(await within(panel).findByRole("button", { name: "Save MP4" })).toHaveClass("primary");
    const reruns = await screen.findAllByRole("button", { name: "Re-run analysis" });
    for (const b of reruns) expect(b).not.toHaveClass("primary");
    expect(primaries()).toHaveLength(1);
  });

  it("Export after saving the video: the strip says so, and the step is done", async () => {
    getExport.mockResolvedValue(exportView({ last_video: { path: "/e/SET 012.mp4", at: "x", fingerprint: "f" }, video_done: true }));
    withEdit();
    await openScreen("/p/p1/export");
    await waitFor(() => expect(strip()).toHaveTextContent("Video saved"));
    await waitFor(() => expect(primaries()).toHaveLength(1));
    expect(primaries()[0]).toHaveTextContent("Show in Finder");
  });

  it("Export after exporting: the strip only says it's done; the panel's hand-off holds the actions", async () => {
    getExport.mockResolvedValue(exportView({ done: true, last_export: { path: "/e/SET 012 full set.xml", at: "x", fingerprint: "f" } }));
    withEdit();
    await openScreen("/p/p1/export");
    await screen.findByRole("region", { name: "Export" });
    await waitFor(() => expect(strip()).toHaveTextContent("Exported to Premiere"));
    expect(within(strip()).queryByRole("button", { name: "Show in Finder" })).toBeNull();
    expect(primaries()).toHaveLength(1);
  });

  it("Export, changed since the last file was made: the strip says so, not as if nothing was ever exported", async () => {
    getExport.mockResolvedValue(exportView({ done: false, last_export: { path: "/e/SET 012.xml", at: "2026-12-24T10:00:00", fingerprint: "old" } }));
    withEdit();
    await openScreen("/p/p1/export");
    await waitFor(() => expect(strip()).toHaveTextContent("Changed since your last export"));
    expect(strip()).toHaveTextContent("Save it again to include the changes.");
  });

  it("Export after several exports: the strip names the last one made", async () => {
    getExport.mockResolvedValue(exportView({
      done: true, last_export: { path: "/e/SET 012.xml", at: "2026-12-24T10:00:00", fingerprint: "f" },
      video_done: true, last_video: { path: "/e/SET 012.mp4", at: "2026-12-24T09:00:00", fingerprint: "f" },
      editor_done: true, last_editor: { path: "/e/SET 012.fcpxml", at: "2026-12-24T11:00:00", fingerprint: "f" },
    }));
    withEdit();
    await openScreen("/p/p1/export");
    await waitFor(() => expect(strip()).toHaveTextContent("Exported for Resolve / Final Cut"));
  });

  describe("no camera in time with the music", () => {
    beforeEach(() => {
      getExport.mockResolvedValue(exportView({ status: "blocked", blocked_reason: "no_synced_camera", effective: null, limits: null }));
      a.getEdit.mockResolvedValue({ status: "blocked", edit: null, settings: { energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] }, effects: FX, footage: {}, blocked_reason: "no_synced_camera", warning: null });
    });

    it.each([["cameras not in time", undefined], ["no cameras", { cameras: [], sync: {} }]])("%s: Next: Export is on, since the sound can be saved, and never the white one", async (_name, over) => {
      if (over) a.getProject.mockResolvedValue(set012(over));
      await openScreen("/p/p1/colour");
      await waitFor(() => expect(next()).toBeEnabled());
      expect(next()).toHaveTextContent("Next: Export");
      expect(next()).not.toHaveClass("primary");
    });

    it("until the music is analyzed Next: Export stays off", async () => {
      a.getEdit.mockResolvedValue({ status: "blocked", edit: null, settings: { energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] }, effects: FX, footage: {}, blocked_reason: "no_analysis", warning: null });
      a.getProject.mockResolvedValue(set012({ cameras: [], sync: {} }));
      await openScreen("/p/p1/colour");
      await screen.findByRole("heading", { name: "Add a camera first" });
      await waitFor(() => expect(a.getEdit).toHaveBeenCalled());
      expect(next()).toBeDisabled();
      expect(next()).toHaveAccessibleDescription("Add a camera first");
    });

    it("Export with no cameras: one message, one white button, and the sound to save", async () => {
      a.getProject.mockResolvedValue(set012({ cameras: [], sync: {} }));
      await openScreen("/p/p1/export");
      expect(await screen.findByRole("button", { name: "Save WAV" })).toBeEnabled();
      expect(screen.getAllByRole("heading", { name: "Add a camera first" })).toHaveLength(1);
      expect(screen.queryByRole("heading", { name: "No footage yet" })).toBeNull();
      expect(screen.getAllByRole("link", { name: "Go to Import" })).toHaveLength(1);
      expect(document.querySelectorAll("main .btn.primary")).toHaveLength(1);
    });
  });

  it("Export before a cut exists: the panel says Make your cut first, once, with no accent", async () => {
    getExport.mockResolvedValue(exportView({ status: "blocked", blocked_reason: "no_edit", effective: null, limits: null }));
    noEdit();
    await openScreen("/p/p1/export");
    const panel = await screen.findByRole("region", { name: "Export" });
    expect(await within(panel).findByRole("heading", { name: "Make your cut first" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Status" })).toBeNull();
    expect(next()).toBeDisabled();
    expect(next()).toHaveAccessibleDescription("Make your cut first");
    expect(primaries()).toHaveLength(0);
  });

  it("Export: renaming a YouTube chapter is the song map's rename (rename_song at the song's middle)", async () => {
    const lines = [
      { frame: 0, seconds: 0, time: "0:00", title: "Song 1", song_index: 0, named: false },
      { frame: 29700, seconds: 990, time: "16:30", title: "Song 2", song_index: 1, named: false },
    ];
    getExport.mockResolvedValue(exportView({ chapters: { lines, text: "0:00 Song 1\n16:30 Song 2\n", ok: false, notes: [] } }));
    const patch = vi.spyOn(api, "patchOverrides").mockResolvedValue(ready());
    withEdit();
    await openScreen("/p/p1/export");
    const panel = await screen.findByRole("region", { name: "Export" });
    fireEvent.click(await within(panel).findByRole("button", { name: "YouTube text" }));
    const field = await within(panel).findByRole("textbox", { name: "Chapter at 16:30 name" });
    await waitFor(() => expect(field).toBeEnabled());
    fireEvent.change(field, { target: { value: "Closer" } });
    fireEvent.blur(field);
    // ready(): Song 2 runs 1000..1990, so its middle is 1495
    await waitFor(() => expect(patch).toHaveBeenCalledWith("p1", [{ op: "rename_song", t: 1495, name: "Closer" }]));
  });

  it("⇧C from Clips never lands on Export: it goes back to the last edit step", async () => {
    withEdit();
    await openScreen("/p/p1/cuts");
    await screen.findByRole("region", { name: "Edit controls" });
    fireEvent.click(screen.getByRole("link", { name: "Export" }));
    await screen.findByRole("region", { name: "Export" });
    fireEvent.keyDown(window, { code: "KeyC", key: "C", shiftKey: true });
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/clips"));
    fireEvent.keyDown(window, { code: "KeyC", key: "C", shiftKey: true });
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/cuts"));
  });

  it("the export view is read on load and on entering Export; off the step a change doesn't ask for it", async () => {
    withEdit();
    await openScreen("/p/p1/cuts");
    await screen.findByRole("region", { name: "Edit controls" });
    await waitFor(() => expect(getExport).toHaveBeenCalledTimes(1));
    await act(async () => emit({ type: "project_changed", project_id: "p1" }));
    expect(getExport).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("link", { name: "Export" }));
    await waitFor(() => expect(getExport).toHaveBeenCalledTimes(2));
    await act(async () => emit({ type: "project_changed", project_id: "p1" }));
    await waitFor(() => expect(getExport).toHaveBeenCalledTimes(3));
  });

  it("Export: Start and End handles on the timeline, greyed outside; a drag sends one change when let go", async () => {
    const patch = vi.spyOn(api, "patchExport").mockImplementation(async (_id, p) =>
      exportView({ settings: { ...exportView().settings, ...p }, effective: { ...exportView().effective!, lead_s: 40, start: 60 } }),
    );
    withEdit();
    await openScreen("/p/p1/export");
    // 0 .. 2000 s over 1000 px: S = 85 s at 42.5 px, E = 1915 s at 957.5 px
    const start = await screen.findByRole("button", { name: "Start: 15 s before the music. Use arrow keys to move." });
    expect(screen.getByRole("button", { name: "End: 15 s after the music. Use arrow keys to move." })).toBeInTheDocument();
    const grey = document.querySelectorAll(".export-outside");
    expect(grey).toHaveLength(2);
    expect(grey[0]).toHaveStyle({ left: "0px", width: "42.5px" });
    expect(grey[1]).toHaveStyle({ left: "957.5px" });
    fireEvent.pointerDown(start, { clientX: 42, pointerId: 1, button: 0 });
    fireEvent.pointerMove(window, { clientX: 35, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 30, pointerId: 1 }); // 60 s: 40 s before the music
    // the playhead follows the handle, and a guide line runs through the timeline at it
    expect(Number(playhead().getAttribute("aria-valuenow"))).toBe(60);
    expect(screen.getByTestId("drag-guide")).toHaveStyle({ left: "30px" });
    fireEvent.pointerUp(window, { clientX: 30, pointerId: 1 });
    expect(screen.queryByTestId("drag-guide")).toBeNull();
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch).toHaveBeenCalledWith("p1", { lead_s: 40 });
    expect(Number(playhead().getAttribute("aria-valuenow"))).toBe(60); // left at the edge it was dragged to
    expect(await screen.findByRole("button", { name: "Start: 40 s before the music. Use arrow keys to move." })).toBeInTheDocument();
  });

  it("Export: a focused handle takes ← and → (a second); other keys still reach the timeline", async () => {
    const patch = vi.spyOn(api, "patchExport").mockImplementation(async (_id, p) => exportView({ settings: { ...exportView().settings, ...p } }));
    withEdit();
    await openScreen("/p/p1/export");
    const end = await screen.findByRole("button", { name: /^End: 15 s after/ });
    // the project opens where the music starts (10 s): that seek is an effect of the same load, and can land just
    // after the handle is on screen
    await waitFor(() => expect(Number(playhead().getAttribute("aria-valuenow"))).toBe(10));
    const t0 = 10;
    fireEvent.keyDown(end, { key: "ArrowRight", code: "ArrowRight" });
    await waitFor(() => expect(patch).toHaveBeenCalledWith("p1", { tail_s: 16 }));
    expect(Number(playhead().getAttribute("aria-valuenow"))).toBe(t0);
    fireEvent.keyDown(document.body, { key: "ArrowRight", code: "ArrowRight" }); // not on a handle: a frame on
    expect(Number(playhead().getAttribute("aria-valuenow"))).toBeCloseTo(t0 + FRAME, 2);
  });

  it("Sync and back: the playhead is where it was, not at the music's start again", async () => {
    withEdit();
    await openScreen("/p/p1/export");
    await loaded();
    const at = () => Number(playhead().getAttribute("aria-valuenow"));
    await waitFor(() => expect(at()).toBe(10));
    fireEvent.keyDown(document.body, { key: "ArrowRight", code: "ArrowRight", shiftKey: true });
    const left = at();
    expect(left).toBeGreaterThan(10);
    fireEvent.click(screen.getByRole("link", { name: /^Sync/ }));
    await waitFor(() => expect(screen.queryByTestId("tracks")).toBeNull());
    fireEvent.click(screen.getByRole("link", { name: /^Export/ }));
    await loaded();
    await waitFor(() => expect(at()).toBe(left));
  });

  it("Export: Show the start and Show the end zoom to the fades", async () => {
    withEdit();
    await openScreen("/p/p1/export");
    await screen.findByRole("button", { name: /^Start: / });
    openView();
    fireEvent.click(screen.getByRole("button", { name: "Show the start" })); // [75, 120]
    expect(document.querySelector(".export-edge.start")).toHaveStyle({ left: `${(10 / 45) * 1000}px` });
    expect(screen.queryByRole("button", { name: /^End: / })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show the end" })); // [1880, 1925]
    expect(document.querySelector(".export-edge.end")).toHaveStyle({ left: `${(35 / 45) * 1000}px` });
  });

  it("Export: Play the intro plays the engine's mix; the playhead follows the sound and the picture fades; Esc stops it", async () => {
    let frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
    const flush = () => {
      const due = frames;
      frames = [];
      act(() => due.forEach((f) => f(0)));
    };
    const start = vi.spyOn(audition, "start");
    const stop = vi.spyOn(audition, "stop");
    vi.spyOn(audition, "header").mockReturnValue("85.000000");
    const position = vi.spyOn(audition, "position").mockReturnValue(0.5);
    withEdit();
    await openScreen("/p/p1/export");
    const panel = await screen.findByRole("region", { name: "Export" });
    fireEvent.click(await within(panel).findByRole("button", { name: "Fades" }));
    fireEvent.click(await within(panel).findByRole("button", { name: "Play the intro" }));
    expect(start.mock.lastCall![0].masterUrl).toContain("/export/preview?which=intro");
    expect(within(panel).getByRole("button", { name: "Stop" })).toBeInTheDocument();
    await act(async () => {});
    flush();
    expect(Number(playhead().getAttribute("aria-valuenow"))).toBeCloseTo(85.5, 6);
    const grid = () => document.querySelector(".video-grid") as HTMLElement;
    expect(grid()).toHaveClass("fading");
    expect(Number(grid().style.getPropertyValue("--picture-opacity"))).toBeCloseTo(Math.SQRT1_2, 3);
    position.mockReturnValue(4);
    flush();
    expect(Number(playhead().getAttribute("aria-valuenow"))).toBeCloseTo(89, 6);
    expect(grid()).not.toHaveClass("fading"); // past the 1 s fade: full picture
    // the view moved to show the start
    expect(document.querySelector(".export-edge.start")).toHaveStyle({ left: `${(10 / 45) * 1000}px` });

    fireEvent.keyDown(window, { key: "Escape", code: "Escape" });
    expect(stop).toHaveBeenCalled();
    expect(within(panel).getByRole("button", { name: "Play the intro" })).toBeInTheDocument();
    expect(grid()).not.toHaveClass("fading");
    flush();
    expect(Number(playhead().getAttribute("aria-valuenow"))).toBeCloseTo(89, 6);
  });

  it("Export: after a project change (a sync nudge, a recording) Play the intro fetches the mix again, never a stale copy", async () => {
    const start = vi.spyOn(audition, "start");
    withEdit();
    await openScreen("/p/p1/export");
    const panel = await screen.findByRole("region", { name: "Export" });
    fireEvent.click(await within(panel).findByRole("button", { name: "Fades" }));
    fireEvent.click(await within(panel).findByRole("button", { name: "Play the intro" }));
    const first = start.mock.lastCall![0].masterUrl;
    fireEvent.click(within(panel).getByRole("button", { name: "Stop" }));
    await act(async () => emit({ type: "project_changed", project_id: "p1" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Play the intro" }));
    expect(start.mock.lastCall![0].masterUrl).not.toBe(first);
  });

  it("Export: a second click stops the preview; Play starts the set instead", async () => {
    const stop = vi.spyOn(audition, "stop");
    vi.spyOn(audition, "header").mockReturnValue("1880.000000");
    withEdit();
    await openScreen("/p/p1/export");
    const panel = await screen.findByRole("region", { name: "Export" });
    fireEvent.click(await within(panel).findByRole("button", { name: "Fades" }));
    fireEvent.click(await within(panel).findByRole("button", { name: "Play the outro" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Stop" }));
    expect(stop).toHaveBeenCalled();
    expect(within(panel).getByRole("button", { name: "Play the outro" })).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole("button", { name: "Play the outro" }));
    stop.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    expect(stop).toHaveBeenCalled();
    expect(within(panel).getByRole("button", { name: "Play the outro" })).toBeInTheDocument();
    // K stops it like it stops the set
    fireEvent.click(within(panel).getByRole("button", { name: "Play the outro" }));
    expect(within(panel).getByRole("button", { name: "Stop" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "k", code: "KeyK" });
    expect(within(panel).getByRole("button", { name: "Play the outro" })).toBeInTheDocument();
  });

  it("Export: Hear it stops a playing intro (one sound at a time)", async () => {
    getExport.mockResolvedValue(
      exportView({ room_camera_id: "c2", cameras: [{ camera_id: "c2", label: "Cam 2", has_sound: true, lead_max_s: 50, tail_max_s: 50 }] }),
    );
    withEdit();
    await openScreen("/p/p1/export");
    const panel = await screen.findByRole("region", { name: "Export" });
    fireEvent.click(await within(panel).findByRole("button", { name: "Fades" }));
    fireEvent.click(await within(panel).findByRole("button", { name: "Play the intro" }));
    expect(within(panel).getByRole("button", { name: "Stop" })).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole("button", { name: "Sound" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Hear it" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Fades" }));
    expect(within(panel).getByRole("button", { name: "Play the intro" })).toBeInTheDocument();
  });

  it("Export: a handle keyed past the view's edge brings the view along; focus stays on it and the playhead doesn't move", async () => {
    vi.spyOn(api, "patchExport").mockReturnValue(new Promise(() => {}));
    withEdit();
    await openScreen("/p/p1/export");
    await screen.findByRole("button", { name: /^Start: / });
    fireEvent.click(openView().getByRole("button", { name: "Show the start" })); // [75, 120]: S = 85
    fireEvent.click(screen.getByRole("button", { name: "View" }));
    const t0 = Number(playhead().getAttribute("aria-valuenow"));
    const handle = screen.getByRole("button", { name: /^Start: / });
    handle.focus();
    for (let i = 0; i < 3; i++) fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft", shiftKey: true }); // 30 s before: 70
    const now = screen.getByRole("button", { name: /^Start: / });
    expect(now).toHaveAccessibleName("Start: 30 s before the music. Use arrow keys to move.");
    expect(document.activeElement).toBe(now);
    const left = Number.parseFloat((document.querySelector(".export-edge.start") as HTMLElement).style.left);
    expect(left).toBeGreaterThanOrEqual(0);
    expect(left).toBeLessThanOrEqual(TRACK_W);
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(Number(playhead().getAttribute("aria-valuenow"))).toBe(t0);
  });

  it("Export: before the first cut the monitor shows the picture the export holds there, faded like Premiere", async () => {
    withEdit();
    await openScreen("/p/p1/export");
    await screen.findByRole("button", { name: /^Start: / });
    const tracks = screen.getByTestId("tracks");
    fireEvent.pointerDown(tracks, { clientX: 46, pointerId: 1 }); // 92 s: the edit starts at 100 on Cam 1, which has picture from 100
    fireEvent.pointerUp(window, { clientX: 46, pointerId: 1 });
    expect(screen.getByTestId("tile-c2")).toHaveClass("on-air"); // Cam 2 has picture there (50..550)
    expect(document.querySelector(".video-grid")).not.toHaveClass("fading");
    fireEvent.pointerDown(tracks, { clientX: 42.75, pointerId: 1 }); // 85.5 s: half a second into the 1 s picture fade
    fireEvent.pointerUp(window, { clientX: 42.75, pointerId: 1 });
    const grid = document.querySelector(".video-grid") as HTMLElement;
    expect(grid).toHaveClass("fading");
    expect(Number(grid.style.getPropertyValue("--picture-opacity"))).toBeCloseTo(Math.SQRT1_2, 3);
    expect(screen.getByTestId("tile-c2")).toHaveClass("on-air");
  });

  it("Export: a seek while the intro plays stops it; the next frame doesn't move the playhead back", async () => {
    let frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
    const flush = () => {
      const due = frames;
      frames = [];
      act(() => due.forEach((f) => f(0)));
    };
    vi.spyOn(audition, "header").mockReturnValue("85.000000");
    vi.spyOn(audition, "position").mockReturnValue(1);
    withEdit();
    await openScreen("/p/p1/export");
    const panel = await screen.findByRole("region", { name: "Export" });
    fireEvent.click(await within(panel).findByRole("button", { name: "Fades" }));
    fireEvent.click(await within(panel).findByRole("button", { name: "Play the intro" }));
    await act(async () => {});
    flush();
    expect(Number(playhead().getAttribute("aria-valuenow"))).toBeCloseTo(86, 6);
    fireEvent.keyDown(document.body, { key: "ArrowRight", code: "ArrowRight" });
    expect(within(panel).getByRole("button", { name: "Play the intro" })).toBeInTheDocument();
    const after = Number(playhead().getAttribute("aria-valuenow"));
    expect(after).toBeCloseTo(86 + FRAME, 2);
    flush();
    expect(Number(playhead().getAttribute("aria-valuenow"))).toBe(after);
  });

  it("Cuts: the edit controls without Effects; the strip leads with the cuts and links the drops to check, and Watch Drop 1 plays from 2 bars before it", async () => {
    withEdit();
    await openScreen("/p/p1/cuts");
    const panel = await screen.findByRole("region", { name: "Edit controls" });
    expect(await within(panel).findByRole("button", { name: "Re-cut all" })).toBeInTheDocument();
    expect(within(panel).queryByTestId("effects")).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
    await screen.findByRole("button", { name: /^Drop 1, Song 1/ });
    const s = strip();
    expect(within(s).getByText("Your cut is ready", { selector: ".step-note *" })).toBeInTheDocument();
    expect(s).not.toHaveTextContent("Drops first");
    expect(within(s).getByRole("link", { name: "3 drops to check" })).toHaveAttribute("href", "/p/p1/drops");
    const watch = within(panel).getByRole("button", { name: "Watch drop 1" });
    expect(watch).not.toHaveClass("primary");
    expect(primaries()).toHaveLength(1);
    expect(next()).toHaveTextContent("Next: Motion");
    expect(next()).toHaveClass("primary"); // the way forward is the one accent
    fireEvent.click(watch);
    expect(await screen.findByRole("button", { name: "Pause" })).toBeInTheDocument();
    expect(Number(playhead().getAttribute("aria-valuenow"))).toBeCloseTo(406, 0); // 2 bars of 2 s before 410
  });

  it("Cuts with no edit: Make cuts is the one accent and the strip points to it, with no button of its own", async () => {
    noEdit();
    await openScreen("/p/p1/cuts");
    const panel = await screen.findByRole("region", { name: "Edit controls" });
    expect(await within(panel).findByRole("button", { name: "Make cuts" })).toHaveClass("primary");
    await waitFor(() => expect(strip()).toHaveTextContent("No cuts yet"));
    expect(within(strip()).queryByRole("button")).toBeNull();
    expect(next()).toBeDisabled();
    expect(next()).toHaveAccessibleDescription("Make your cuts first");
    expect(primaries()).toHaveLength(1);
  });

  it("Cuts while the edit loads, or when it fails to: no status line, the panel stands alone", async () => {
    await openScreen("/p/p1/cuts"); // getEdit never answers
    await screen.findByRole("button", { name: /^Drop 1, Song 1/ });
    expect(screen.queryByRole("region", { name: "Status" })).toBeNull();
  });

  it("Watch Drop {k} follows the playhead: the next found drop at or after it, else Drop 1", async () => {
    withEdit();
    await openScreen("/p/p1/cuts");
    await screen.findByRole("button", { name: "Watch drop 1" });
    for (let i = 0; i < 3; i++) fireEvent.keyDown(window, { key: "ArrowDown", code: "ArrowDown" }); // 50, 100, 550 s
    expect(Number(playhead().getAttribute("aria-valuenow"))).toBeCloseTo(550, 0);
    const watch = await screen.findByRole("button", { name: "Watch drop 2" });
    fireEvent.click(watch);
    expect(await screen.findByRole("button", { name: "Pause" })).toBeInTheDocument();
    expect(Number(playhead().getAttribute("aria-valuenow"))).toBeCloseTo(806, 0); // 2 bars before 810
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    fireEvent.keyDown(window, { key: "End", code: "End" });
    expect(await screen.findByRole("button", { name: "Watch drop 1" })).toBeInTheDocument(); // past the last: wraps
  });

  it("Cuts with one unchecked drop: the title stays the cuts line and the quiet link says 1 drop to check", async () => {
    a.getAnalysis.mockResolvedValue(ready({ drops: [drop(410)] }));
    withEdit();
    await openScreen("/p/p1/cuts");
    await screen.findByRole("button", { name: /^Drop 1, Song 1/ });
    const s = within(strip());
    expect(await s.findByText("Your cut is ready", { selector: ".step-note *" })).toBeInTheDocument();
    expect(s.getByRole("link", { name: "1 drop to check" })).toHaveAttribute("href", "/p/p1/drops");
  });

  it("with every drop set the strip has no drops to check link", async () => {
    a.getAnalysis.mockResolvedValue(ready({ drops: [drop(410, { confirmed: true })] }));
    withEdit();
    await openScreen("/p/p1/cuts");
    await screen.findByRole("button", { name: /^Drop 1, Song 1/ });
    await screen.findByRole("button", { name: "Watch drop 1" });
    expect(strip()).not.toHaveTextContent("to check");
    expect(within(strip()).queryByRole("link", { name: /drops? to check/ })).toBeNull();
  });

  it("Motion: its own panel and no cut controls; the panel says what Motion does, Next: Color is the one accent", async () => {
    withEdit();
    await openScreen("/p/p1/motion");
    const panel = await screen.findByRole("region", { name: "Motion controls" });
    expect(await within(panel).findByTestId("effects")).toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "Re-cut all" })).toBeNull();
    await screen.findByRole("button", { name: /^Drop 1, Song 1/ });
    expect(within(strip()).getByText("Zooms, bigger on drops", { selector: ".step-note *" })).toBeInTheDocument();
    expect(within(strip()).getByRole("link", { name: "3 drops to check" })).toHaveAttribute("href", "/p/p1/drops");
    expect(next()).toHaveClass("primary");
    expect(primaries()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Next: Color" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/colour"));
  });

  it("Motion with a stale edit: a plain Go to Cuts to update the cut", async () => {
    a.getEdit.mockResolvedValue({ status: "stale", edit, settings, effects: FX, footage: {}, blocked_reason: null, warning: null });
    await openScreen("/p/p1/motion");
    expect(await within(await screen.findByRole("region", { name: "Status" })).findByRole("link", { name: "Update on Cuts" })).toHaveAttribute("href", "/p/p1/cuts");
    expect(primaries()).toHaveLength(0);
  });

  it("Motion with no edit: a plain Go to Cuts link", async () => {
    noEdit();
    await openScreen("/p/p1/motion");
    await screen.findByRole("region", { name: "Motion controls" });
    expect(within(strip()).getByRole("link", { name: "Go to Cuts" })).toHaveAttribute("href", "/p/p1/cuts");
    expect(primaries()).toHaveLength(0);
  });

  // the page's one accent: Add a clip for every drop with no clips, Save all clips once there are some
  it("Clips: a page of its own with no timeline; Add a clip for every drop is the accent", async () => {
    noEdit();
    localStorage.setItem("boothsync:clips-auto:p1", "true"); // its first clips were made, then deleted
    vi.spyOn(api, "patchClips").mockResolvedValue({ clips: [], added: [], existing: null });
    await openScreen("/p/p1/clips");
    const panel = await screen.findByRole("region", { name: "Clips" });
    expect(await within(panel).findByText(/^No clips yet/)).toBeInTheDocument();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Next: / })).toBeNull(); // the last step
    const add = await within(panel).findByRole("button", { name: "Add a clip for every drop" });
    expect(add).toHaveClass("primary");
    expect(primaries()).toHaveLength(1);
    expect(screen.queryByTestId("tracks")).toBeNull();
    expect(screen.queryByTestId("parts-row")).toBeNull();
    fireEvent.click(add);
    await waitFor(() => expect(api.patchClips).toHaveBeenCalledWith("p1", [{ op: "add_every_drop" }]));
  });

  it("the Clips page counts the clips", async () => {
    noEdit();
    const c = (id: string, start: number) => ({
      id, start, end: start + 48, name: `Clip ${id}`, auto_name: false, source: "span" as const, song_id: "s1", song_label: "Song 1",
      drop_n: null, bars: 24, drop_missing: false, drop_t: null, created_at: "2026-01-01T00:00:00Z",
      seconds: 48, in_range: true, stale: false, has_edit: false, export_state: "never" as const, fade_out_s: 2, edit_settings: null, effect_settings: null, last_export: null,
    });
    vi.spyOn(api, "getClips").mockResolvedValueOnce({ clips: [c("a", 100)] }).mockResolvedValue({ clips: [c("a", 100), c("b", 300)] });
    const { unmount } = await openScreen("/p/p1/clips");
    const panel = await screen.findByRole("region", { name: "Clips" });
    const head = () => screen.getByRole("region", { name: "Your clips" });
    await within(panel).findByRole("listitem", { name: "Clip a" });
    expect(head()).toHaveTextContent(/^1 clip(?!s)/);
    unmount();
    await openScreen("/p/p1/clips");
    await within(await screen.findByRole("region", { name: "Clips" })).findByRole("listitem", { name: "Clip b" });
    expect(head()).toHaveTextContent(/^2 clips/);
  });

  it("⇧C works while the edit is still loading", async () => {
    await openScreen("/p/p1/cuts"); // getEdit never answers
    await screen.findByRole("button", { name: /^Drop 1, Song 1/ });
    fireEvent.keyDown(window, { code: "KeyC", key: "C", shiftKey: true });
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/clips"));
    expect(await screen.findByRole("region", { name: "Clips" })).toBeInTheDocument();
  });

  it("the song map summary opened on Drops closes when the step changes", async () => {
    noEdit();
    await openScreen("/p/p1/drops");
    // a plain button while it is the panel's one rare action; in the ⋯ menu once there are more
    const opener = await screen.findByRole("button", { name: /^(Song map summary|Drops actions)$/ });
    fireEvent.click(opener);
    if (opener.getAttribute("aria-haspopup") === "menu") fireEvent.click(await screen.findByRole("menuitem", { name: "Song map summary" }));
    expect(await screen.findByRole("button", { name: "Back to Drops" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Cuts" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/cuts"));
    fireEvent.click(screen.getByRole("link", { name: /^Drops/ }));
    expect(await screen.findByRole("region", { name: "Drops" })).toBeInTheDocument();
  });

  for (const [id, path, name, first, rest] of [
    ["cuts", "cuts", "Cuts", "The Cuts row", ["Looks", "A cut"]],
    ["motion", "motion", "Motion", "The Motion row", ["Pick a style"]],
    ["export", "export", "Export", "Start and end", ["Every setting", "Save MP4"]],
  ] as const) {
    it(`the ${name} tour opens once on a first visit and is in Help as Show the ${name} tour`, async () => {
      localStorage.removeItem(`boothsync:tour:${id}`);
      withEdit();
      await openScreen(`/p/p1/${path}`);
      expect(await screen.findByRole("dialog", { name: first })).toBeInTheDocument();
      for (const n of rest) {
        fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Next" }));
        expect(await screen.findByRole("dialog", { name: n })).toBeInTheDocument();
      }
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Done" }));
      expect(localStorage.getItem(`boothsync:tour:${id}`)).not.toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "Help" }));
      await userEvent.click(screen.getByRole("menuitem", { name: `Show the ${name} tour` }));
      expect(await screen.findByRole("dialog", { name: first })).toBeInTheDocument();
    });
  }
});

describe("Timeline: the workspace (resize, fold, move, layouts)", () => {
  const settings: EditSettings = { energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] };
  const shot = (start: number, end: number, camera_id: string): Shot => ({
    start, end, camera_id, recording_id: camera_id === "c1" ? "r1" : "r2", locked: false, part_id: null, cut: "beat", alive: 0.5, flags: [], effects: [],
  });
  const SHOTS = [shot(100, 300, "c1"), shot(300, 410, "c2"), shot(410, 500, "c1")];
  const edit: Edit = { schema_version: 1, created_at: "2026-01-01T00:00:00Z", seed: 1, inputs_hash: "h", settings, shots: SHOTS, stats: { alive: 50, shots: 3, median_shot_beats: 8, shares: [] }, notes: [] };
  const clearLayouts = () => Object.keys(localStorage).filter((k) => k.startsWith("boothsync:layout:")).forEach((k) => localStorage.removeItem(k));
  beforeEach(() => {
    clearLayouts();
    a.getAnalysis.mockResolvedValue(ready());
    vi.spyOn(api, "getClips").mockResolvedValue({ clips: [] });
    a.getEdit.mockResolvedValue({ status: "ready", edit, settings, effects: FX, footage: {}, blocked_reason: null, warning: null });
  });
  afterEach(clearLayouts);
  const tlScreen = () => document.querySelector<HTMLElement>(".tl-screen")!;
  const openPicker = () => {
    return openView();
  };

  it("folds the side panel to a named rail and opens it again (rail, button and ⇧\\)", async () => {
    await openScreen("/p/p1/cuts");
    await screen.findByRole("region", { name: "Edit controls" });
    fireEvent.click(screen.getByRole("button", { name: "Collapse Cuts" }));
    const rail = screen.getByRole("button", { name: "Show Cuts" });
    expect(rail).toHaveAttribute("aria-expanded", "false");
    expect(rail).toHaveTextContent("Cuts");
    expect(screen.queryByRole("region", { name: "Edit controls" })).toBeNull();
    expect(tlScreen()).toHaveAttribute("data-panels", "folded");
    fireEvent.click(rail);
    expect(await screen.findByRole("region", { name: "Edit controls" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "|", code: "Backslash", shiftKey: true });
    expect(screen.getByRole("button", { name: "Show Cuts" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "|", code: "Backslash", shiftKey: true });
    expect(await screen.findByRole("region", { name: "Edit controls" })).toBeInTheDocument();
  });

  it("the panel's divider is a separator: arrow keys widen it, a double-click puts it back", async () => {
    await openScreen("/p/p1/cuts");
    await screen.findByRole("region", { name: "Edit controls" });
    const div = screen.getAllByRole("separator", { name: "Panel width" })[0];
    expect(div).toHaveAttribute("aria-valuenow", "320");
    fireEvent.keyDown(div, { key: "ArrowLeft" }); // the panel is on the right: moving left widens it
    expect(tlScreen().style.getPropertyValue("--side-w")).toBe("336px");
    fireEvent.doubleClick(div);
    expect(tlScreen().style.getPropertyValue("--side-w")).toBe("320px");
    const h = screen.getByRole("separator", { name: "Video height" });
    expect(h).toHaveAttribute("aria-orientation", "horizontal");
  });

  it("the layouts in the View menu: Watch folds the panel, Timeline makes the picture short, Edit puts it back", async () => {
    await openScreen("/p/p1/cuts");
    await screen.findByRole("region", { name: "Edit controls" });
    let pick = openPicker();
    expect(pick.getByRole("radio", { name: "Edit" })).toHaveAttribute("aria-checked", "true");
    expect(pick.getByRole("radio", { name: "My layout" })).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(pick.getByRole("radio", { name: "Watch" }));
    expect(screen.getByRole("button", { name: "Show Cuts" })).toBeInTheDocument();
    fireEvent.click(pick.getByRole("radio", { name: "Timeline" }));
    expect(await screen.findByRole("region", { name: "Edit controls" })).toBeInTheDocument();
    const rows = () => document.querySelector<HTMLElement>(".tl-work")!.style.gridTemplateRows;
    expect(rows()).toContain("180px"); // the picture's row is that tall; the timeline takes the rest
    fireEvent.click(pick.getByRole("radio", { name: "Edit" }));
    expect(rows()).not.toContain("180px");
    pick = within(screen.getByRole("dialog", { name: "View" }));
    fireEvent.click(pick.getByRole("button", { name: "Reset layout" }));
    expect(pick.getByRole("radio", { name: "Edit" })).toHaveAttribute("aria-checked", "true");
  });

  it("Panel side: Left puts the panel before the picture, and the arrangement is My layout", async () => {
    await openScreen("/p/p1/cuts");
    const panel = await screen.findByRole("region", { name: "Edit controls" });
    const pick = openPicker();
    fireEvent.click(within(pick.getByRole("radiogroup", { name: "Panel side" })).getByRole("radio", { name: "Left" }));
    expect(tlScreen()).toHaveAttribute("data-side", "left");
    const video = document.querySelector(".ws-video")!;
    const slot = panel.closest(".ws-side-slot")!;
    expect(slot.compareDocumentPosition(video) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(pick.getByRole("radio", { name: "My layout" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(pick.getByRole("radio", { name: "Edit" }));
    expect(tlScreen()).toHaveAttribute("data-side", "left"); // a preset keeps the side
    fireEvent.click(pick.getByRole("radio", { name: "My layout" }));
    expect(pick.getByRole("radio", { name: "My layout" })).toHaveAttribute("aria-checked", "true");
  });

  it("one layout for every step: Cuts folded, then Drops is folded too", async () => {
    const { unmount } = await openScreen("/p/p1/cuts");
    await screen.findByRole("region", { name: "Edit controls" });
    fireEvent.click(screen.getByRole("button", { name: "Collapse Cuts" }));
    unmount();
    await openScreen("/p/p1/drops");
    expect(await screen.findByRole("button", { name: "Show Drops" })).toBeInTheDocument();
  });

  it("the step's panel runs the window's height beside the picture and the timeline; folding the picture leaves a Video rail", async () => {
    await openScreen("/p/p1/cuts");
    await screen.findByRole("region", { name: "Edit controls" });
    const side = () => screen.getByRole("region", { name: "Edit controls" }).closest(".ws-side-slot");
    // one column of panels beside one column of picture, transport and timeline (audit U14)
    expect(side()?.parentElement).toHaveClass("tl-work");
    expect(document.querySelector(".tl-main")?.querySelector(".ws-video")).not.toBeNull();
    expect(document.querySelector(".tl-main")?.querySelector('[aria-label="Timeline"]')).not.toBeNull();
    const panel = screen.getByRole("region", { name: "Edit controls" });
    fireEvent.click(screen.getByRole("button", { name: "Collapse video" }));
    const rail = screen.getByRole("button", { name: "Show video" });
    expect(rail).toHaveAttribute("aria-expanded", "false");
    expect(document.querySelector(".ws-video")).toHaveClass("ws-hidden"); // still mounted: playback goes on
    expect(screen.getByRole("region", { name: "Edit controls" })).toBe(panel); // the panel stays put, never remounted
    fireEvent.click(rail);
    expect(side()).not.toBeNull();
  });
});
