import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineEvent, Project, SyncResult } from "../api/types";
import { formatTimecode } from "../lib/timecode";
import { cam, job, media, project, rec, sync } from "../test/fixtures";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    api: { ...actual.api, getProject: vi.fn(), projectJobs: vi.fn(), health: vi.fn(), waveform: vi.fn() },
    subscribe: vi.fn(),
  };
});

import { api, subscribe } from "../api/client";
import App from "../App";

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
function renderScreen() {
  return render(
    <MemoryRouter initialEntries={["/p/p1/timeline"]}>
      <App />
      <Where />
    </MemoryRouter>,
  );
}

let play: ReturnType<typeof vi.spyOn>;
let pause: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(subscribe).mockImplementation((cb) => {
    emit = cb;
    return () => {};
  });
  a.getProject.mockResolvedValue(set012());
  a.projectJobs.mockResolvedValue([]);
  a.waveform.mockResolvedValue({ peaks: [0, 0] });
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
    renderScreen();
    const b1 = await within(await screen.findByRole("group", { name: "Cam 1 lane" })).findAllByRole("button", { name: /GX/ });
    expect(b1).toHaveLength(1);
    expect(b1[0]).toHaveStyle({ left: "50px", width: "500px" });
    const b2 = within(lane("Cam 2")).getAllByRole("button", { name: /GX/ });
    expect(b2).toHaveLength(2);
    expect(b2[0]).toHaveStyle({ left: "25px", width: "250px" });
    expect(b2[1]).toHaveStyle({ left: "600px", width: "300px" });
  });

  it("names a block with camera, file, master span and status", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    expect(within(lane("Cam 2")).getByRole("button", { name: "Cam 2 GX010044, 0:00:50 to 0:09:10, Needs review" })).toBeInTheDocument();
    expect(within(lane("Cam 1")).getByRole("button", { name: "Cam 1 GX010021, 0:01:40 to 0:18:20, Synced" })).toBeInTheDocument();
  });

  it("marks a status edge on blocks that are not ok and shows +n chapters", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    const nr = within(lane("Cam 2")).getByRole("button", { name: /GX010044/ });
    expect(nr).toHaveClass("edge-review");
    expect(nr).toHaveTextContent("GX010044 +1");
    expect(within(lane("Cam 1")).getByRole("button", { name: /GX010021/ }).className).not.toMatch(/edge-/);
  });

  it("hatches an offline block and keeps the word Offline in it", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    const off = within(lane("Cam 2")).getByRole("button", { name: /GX040044/ });
    expect(off).toHaveClass("hatch-offline");
    expect(off).toHaveTextContent("Offline");
  });

  it("lists recordings it can't place as not synced, with a Set offset link to Sync review", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    const l3 = lane("Cam 3");
    expect(l3).toHaveTextContent("1 not synced: GX010051");
    expect(within(l3).queryAllByRole("button", { name: /GX/ })).toHaveLength(0);
    const link = within(l3).getByRole("link", { name: "Set offset" });
    expect(link).toHaveAttribute("href", "/p/p1/sync?rec=r4");
  });

  it("puts label, role and the most urgent badge in each lane header", async () => {
    renderScreen();
    const head = await screen.findByTestId("lane-head-c2");
    expect(head).toHaveTextContent("Cam 2");
    expect(head).toHaveTextContent("DJ face");
    expect(within(head).getByText("Needs review")).toHaveClass("badge", "review");
    expect(within(screen.getByTestId("lane-head-c1")).queryByText(/Synced|review|offset/)).toBeNull();
    expect(within(screen.getByTestId("lane-head-c3")).getByText("Needs offset")).toBeInTheDocument();
  });

  it("shows a running badge while a camera's sync job runs", async () => {
    a.projectJobs.mockResolvedValue([job("j1", { kind: "sync", target: "r1", status: "running" })]);
    renderScreen();
    const head = await screen.findByTestId("lane-head-c1");
    expect(within(head).getByText("Running")).toHaveClass("badge", "running");
  });

  it("draws ruler ticks adapted to the zoom", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    // 2000 s over 1000 px: 5 min ticks
    const ruler = screen.getByTestId("ruler");
    expect(within(ruler).getByText("5:00")).toBeInTheDocument();
    expect(within(ruler).getByText("30:00")).toBeInTheDocument();
    expect(within(ruler).queryByText("1:00")).toBeNull();
  });
});

describe("Timeline: master waveform", () => {
  it("fetches peaks for the visible range at one point per px", async () => {
    renderScreen();
    await waitFor(() => expect(a.waveform).toHaveBeenCalledWith("p1", "master", 0, 2000, TRACK_W));
  });

  it("says when the waveform can't load and retries", async () => {
    a.waveform.mockRejectedValueOnce(new Error("boom"));
    renderScreen();
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByText(/Waveform unavailable\./)).toBeInTheDocument();
    fireEvent.click(retry);
    await waitFor(() => expect(a.waveform).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(/Waveform unavailable/)).toBeNull());
  });
});

describe("Timeline: video grid", () => {
  it("shows every camera at once, labelled with name and role, muted", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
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
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    expect(within(screen.getByTestId("tile-c1")).getByText("No footage here")).toBeInTheDocument();
    expect(within(screen.getByTestId("tile-c3")).getByText("Not synced")).toBeInTheDocument();
  });

  it("offline slate where an offline recording has no proxy", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    fireEvent.pointerDown(screen.getByTestId("tracks"), { clientX: 700, pointerId: 1 }); // 1400 s
    fireEvent.pointerUp(window, { clientX: 700, pointerId: 1 });
    expect(within(screen.getByTestId("tile-c2")).getByText("Offline. Connect the drive.")).toBeInTheDocument();
    // Cam 1 stopped at 1100 s
    expect(within(screen.getByTestId("tile-c1")).getByText("No footage here")).toBeInTheDocument();
  });

  it("shows the sync badge on a tile that is not ok", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    expect(within(screen.getByTestId("tile-c2")).getByText("Needs review")).toBeInTheDocument();
    expect(within(screen.getByTestId("tile-c1")).queryByText("Synced")).toBeNull();
  });

  it("double-click maximises a tile, Esc restores", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    fireEvent.doubleClick(screen.getByTestId("tile-c2"));
    // the other tiles stay mounted (their buffers survive) but hidden
    expect(screen.getByTestId("tile-c1")).not.toBeVisible();
    expect(screen.getByTestId("tile-c2")).toHaveClass("max");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByTestId("tile-c1")).toBeVisible();
  });

  it("clicking a tile selects that camera's lane", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    fireEvent.click(screen.getByTestId("tile-c2"));
    expect(screen.getByTestId("lane-head-c2")).toHaveClass("selected");
    expect(screen.getByTestId("lane-head-c1")).not.toHaveClass("selected");
  });

  it("puts the 16:9 crop guide on an 8:7 picture", async () => {
    const p = set012();
    p.cameras[0].recordings[0].media = [{ ...media("/x/GX010021.MP4"), aspect_label: "8:7" }];
    a.getProject.mockResolvedValue(p);
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    fireEvent.pointerDown(screen.getByTestId("tracks"), { clientX: 300, pointerId: 1 }); // 600 s: both cameras have footage
    fireEvent.pointerUp(window, { clientX: 300, pointerId: 1 });
    expect(screen.getByTestId("tile-c1").querySelector(".crop-guide")).not.toBeNull();
    expect(screen.getByTestId("tile-c2").querySelector(".crop-guide")).toBeNull();
  });
});

describe("Timeline: transport and seeking", () => {
  it("reads drop-frame timecode at the project fps, with the duration and fps", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    expect(readout()).toHaveTextContent("00:00:00;00");
    expect(readout()).toHaveAttribute("aria-live", "off");
    expect(screen.getByText(`/ ${formatTimecode(2000, FPS)}`)).toBeInTheDocument();
    expect(screen.getByText("29.97 fps")).toBeInTheDocument();
  });

  it("click on a lane seeks the master and every follower", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    fireEvent.pointerDown(screen.getByTestId("tracks"), { clientX: 250, pointerId: 1 }); // 500 s
    fireEvent.pointerUp(window, { clientX: 250, pointerId: 1 });
    expect(masterAudio().currentTime).toBeCloseTo(500);
    expect(readout()).toHaveTextContent(formatTimecode(500, FPS));
    expect(playhead()).toHaveAttribute("aria-valuetext", formatTimecode(500, FPS));
    const v1 = document.querySelector('video[aria-label="Cam 1, Wide"]') as HTMLVideoElement;
    expect(v1.currentTime).toBeCloseTo(400); // offset 100
  });

  it("dragging scrubs: the playhead follows, followers catch up on release", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    const tracks = screen.getByTestId("tracks");
    fireEvent.pointerDown(tracks, { clientX: 100, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 300, pointerId: 1 });
    expect(readout()).toHaveTextContent(formatTimecode(600, FPS));
    fireEvent.pointerUp(window, { clientX: 320, pointerId: 1 });
    const v1 = document.querySelector('video[aria-label="Cam 1, Wide"]') as HTMLVideoElement;
    expect(v1.currentTime).toBeCloseTo(540);
  });

  it("Space plays, K pauses; the button follows the master's state", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    expect(play).toHaveBeenCalled();
    act(() => {
      masterAudio().dispatchEvent(new Event("play"));
    });
    expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "k", code: "KeyK" });
    expect(pause).toHaveBeenCalled();
    act(() => {
      masterAudio().dispatchEvent(new Event("pause"));
    });
    expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
  });

  it("arrows step one frame (five with shift); Home and End jump to the master's ends", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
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
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    fireEvent.keyDown(window, { key: "End" });
    fireEvent.keyDown(window, { key: "j", code: "KeyJ" });
    expect(masterAudio().currentTime).toBeCloseTo(1995);
    fireEvent.keyDown(window, { key: "l", code: "KeyL" });
    expect(play).toHaveBeenCalled();
  });

  it("↑ / ↓ jump between coverage edges", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(masterAudio().currentTime).toBeCloseTo(50);
    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(masterAudio().currentTime).toBeCloseTo(100);
    fireEvent.keyDown(window, { key: "ArrowUp" });
    expect(masterAudio().currentTime).toBeCloseTo(50);
  });

  it("↵ on a coverage block seeks to its start", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    const b = within(lane("Cam 2")).getByRole("button", { name: /GX040044/ });
    b.focus();
    fireEvent.click(b, { detail: 0 });
    expect(masterAudio().currentTime).toBeCloseTo(1200);
  });

  it("= zooms in around the playhead, \\ fits the whole set again", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    fireEvent.keyDown(window, { key: "=" });
    const b = within(lane("Cam 1")).getByRole("button", { name: /GX010021/ });
    // view 0..1000 s: the block starts at 100 px and runs off the right edge (clipped 2 px past it)
    expect(b).toHaveStyle({ left: "100px", width: "902px" });
    fireEvent.keyDown(window, { key: "\\" });
    expect(b).toHaveStyle({ width: "500px", left: "50px" });
  });

  it("reads punctuation keys by code too (layout-independent), and a jump off screen brings the view along", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    fireEvent.keyDown(window, { key: "", code: "Equal" }); // view 0..1000 s
    expect(within(lane("Cam 2")).queryByRole("button", { name: /GX040044/ })).toBeNull();
    fireEvent.keyDown(window, { key: "End" }); // 2000 s: the view pages to 1000..2000
    expect(within(lane("Cam 2")).getByRole("button", { name: /GX040044/ })).toHaveStyle({ left: "200px" });
    fireEvent.keyDown(window, { key: "", code: "Backslash" });
    expect(within(lane("Cam 1")).getByRole("button", { name: /GX010021/ })).toHaveStyle({ left: "50px", width: "500px" });
  });

  it("the wheel zooms around the pointer; shift + wheel pans", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    const tracks = screen.getByTestId("tracks");
    const b = within(lane("Cam 1")).getByRole("button", { name: /GX010021/ });
    // pointer at the block's start (x = 50): it stays put while the block widens
    fireEvent.wheel(tracks, { deltaY: -200, clientX: 50 });
    const left = parseFloat(b.style.left);
    const width = parseFloat(b.style.width);
    expect(left).toBeCloseTo(50, 0);
    expect(width).toBeGreaterThan(500);
    fireEvent.wheel(tracks, { deltaY: 100, shiftKey: true });
    expect(parseFloat(b.style.left)).toBeLessThan(left);
  });

  it("T speaks the timecode", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    fireEvent.keyDown(window, { key: "t", code: "KeyT" });
    expect(screen.getByTestId("tl-live")).toHaveTextContent("00:00:00;00");
  });

  it("ignores keys while typing", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    const input = document.createElement("input");
    document.body.appendChild(input);
    fireEvent.keyDown(input, { key: "End" });
    expect(masterAudio().currentTime).toBe(0);
    input.remove();
  });
});

describe("Timeline: states", () => {
  it("soft gate when recordings need attention, with a way to Sync review", async () => {
    renderScreen();
    const notice = await screen.findByText(/2 recordings need review\./);
    expect(within(notice.closest(".notice") as HTMLElement).getByRole("link", { name: "Go to sync review" })).toHaveAttribute("href", "/p/p1/sync");
  });

  it("no soft gate when everything is synced", async () => {
    a.getProject.mockResolvedValue(project({ master_audio: { ...media("/m.wav"), duration_s: 2000 }, cameras: [cam("Cam 1", [rec("r1")], "c1")], sync: { r1: placed(0) } }));
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    expect(screen.queryByText(/need review|needs review/)).toBeNull();
  });

  it("master unset: says what to do, transport disabled", async () => {
    a.getProject.mockResolvedValue(set012({ master_audio: null, sync: {} }));
    renderScreen();
    expect(await screen.findByText("Set the master audio on Import. It's the clock for this timeline.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Play" })).toBeDisabled();
    expect(masterAudio()).toBeNull();
  });

  it("master offline: play disabled and the transport says so; the waveform area is hatched", async () => {
    a.getProject.mockResolvedValue(set012({ master_offline: true }));
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    expect(screen.getByRole("button", { name: "Play" })).toBeDisabled();
    expect(screen.getAllByText("Master audio is offline.").length).toBeGreaterThan(0);
    expect(screen.getByTestId("master-lane")).toHaveClass("hatch-offline");
  });

  it("no cameras: invites adding footage; the master lane still renders", async () => {
    a.getProject.mockResolvedValue(set012({ cameras: [], sync: {} }));
    renderScreen();
    expect(await screen.findByText(/Nothing on the timeline yet\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Add footage on Import" })).toHaveAttribute("href", "/p/p1/import");
    expect(screen.getByTestId("master-lane")).toBeInTheDocument();
  });

  it("loading: skeleton grid and lanes, transport not yet there", async () => {
    let resolve: (p: Project) => void = () => {};
    a.getProject.mockReturnValue(new Promise((r) => (resolve = r)));
    renderScreen();
    expect(document.querySelector(".tl-skeleton")).not.toBeNull();
    await act(async () => resolve(set012()));
    expect(await screen.findByRole("group", { name: "Cam 1 lane" })).toBeInTheDocument();
  });

  it("a refetch that lands a sync result moves a camera onto the timeline", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r4: placed(300) } }));
    await act(async () => emit({ type: "project_changed", project_id: "p1" }));
    await waitFor(() => expect(within(lane("Cam 3")).getAllByRole("button", { name: /GX010051/ })).toHaveLength(1));
  });
});
