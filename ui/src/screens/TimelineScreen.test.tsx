import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineEvent, Project, SyncResult } from "../api/types";
import { FX } from "../lib/fxFixture";
import { formatTimecode } from "../lib/timecode";
import { MINUS } from "../lib/timeline";
import { cam, job, media, project, rec, sync } from "../test/fixtures";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    api: { ...actual.api, getProject: vi.fn(), projectJobs: vi.fn(), health: vi.fn(), waveform: vi.fn(), getAnalysis: vi.fn(), getEdit: vi.fn() },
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
    expect(within(lane("Cam 2")).getByRole("button", { name: "Cam 2 GX010044, 0:00:50.000 to 0:09:10.000, Needs review" })).toBeInTheDocument();
    expect(within(lane("Cam 1")).getByRole("button", { name: "Cam 1 GX010021, 0:01:40.000 to 0:18:20.000, Synced" })).toBeInTheDocument();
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

  it("lists recordings it can't place in the lane head, with Set offset per recording that needs one", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    expect(within(lane("Cam 3")).queryAllByRole("button", { name: /GX/ })).toHaveLength(0);
    expect(lane("Cam 3")).not.toHaveTextContent("not synced"); // never drawn over coverage
    const head = screen.getByTestId("lane-head-c3");
    expect(head).toHaveTextContent("1 not synced: GX010051");
    expect(within(head).getByRole("link", { name: "Set offset for GX010051" })).toHaveAttribute("href", "/p/p1/sync?rec=r4");
  });

  it("a recording still syncing says so and offers no link", async () => {
    const p = set012();
    p.cameras[2].recordings.push(rec("r5", { files: ["/Volumes/T7/012/GX020051.MP4"] }));
    a.getProject.mockResolvedValue(p);
    a.projectJobs.mockResolvedValue([job("j5", { kind: "sync", target: "r5", status: "running" })]);
    renderScreen();
    const head = await screen.findByTestId("lane-head-c3");
    expect(head).toHaveTextContent("2 not synced");
    expect(head).toHaveTextContent("GX020051 Syncing…");
    expect(within(head).getAllByRole("link")).toHaveLength(1);
  });

  it("set by hand gets its badge and an ok-coloured edge", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r1: placed(100, { status: "manual" }) } }));
    renderScreen();
    const head = await screen.findByTestId("lane-head-c1");
    expect(within(head).getByText("Set by hand")).toHaveClass("badge", "ok");
    expect(within(lane("Cam 1")).getByRole("button", { name: /GX010021/ })).toHaveClass("edge-ok");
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

  it("says why in a visible lane note, the block title and its label", async () => {
    const base = set012();
    a.getProject.mockResolvedValue(
      set012({
        sync: { ...base.sync, r2: { ...base.sync.r2, status: "needs_review", reasons: [{ code: "low_agreement", short: "Weak match", detail: "Only 3 of 9 windows agree.", level: "warn" }] } },
      }),
    );
    renderScreen();
    const head = await screen.findByTestId("lane-head-c2");
    expect(head).toHaveTextContent("GX010044: Weak match");
    const block = within(lane("Cam 2")).getByRole("button", { name: /GX010044.*Needs review: Weak match/ });
    expect(block).toHaveAttribute("title", expect.stringContaining("Weak match"));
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

  it("clicking a tile selects that camera's lane", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    const t2 = screen.getByRole("button", { name: "Cam 2, DJ face" });
    expect(t2).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(t2);
    expect(screen.getByTestId("lane-head-c2")).toHaveClass("selected");
    expect(screen.getByTestId("lane-head-c1")).not.toHaveClass("selected");
    expect(t2).toHaveAttribute("aria-pressed", "true");
    // focus selects too
    fireEvent.focus(screen.getByRole("button", { name: "Cam 1, Wide" }));
    expect(screen.getByTestId("lane-head-c1")).toHaveClass("selected");
  });

  it("a visible maximise button per tile; ↵ on a focused tile maximises", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    fireEvent.click(screen.getByRole("button", { name: "Maximise Cam 1" }));
    expect(screen.getByTestId("tile-c1")).toHaveClass("max");
    fireEvent.click(screen.getByRole("button", { name: "Restore · Esc" }));
    expect(screen.getByTestId("tile-c2")).toBeVisible();
    fireEvent.keyDown(screen.getByRole("button", { name: "Cam 2, DJ face" }), { key: "Enter" });
    expect(screen.getByTestId("tile-c2")).toHaveClass("max");
  });

  it("shows the selected camera's sync numbers in its caption", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    fireEvent.click(screen.getByRole("button", { name: "Cam 1, Wide" }));
    expect(within(screen.getByTestId("tile-c1")).getByText("offset 1:40.000 · +0.0 ppm · nudge +0 f · 97%")).toBeInTheDocument();
  });

  it("dims a tile's picture while its seek is in flight", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    fireEvent.pointerDown(screen.getByTestId("tracks"), { clientX: 300, pointerId: 1 }); // 600 s, inside Cam 1
    fireEvent.pointerUp(window, { clientX: 300, pointerId: 1 });
    const v1 = document.querySelector('video[aria-label="Cam 1, Wide"]') as HTMLVideoElement;
    fireEvent(v1, new Event("seeking"));
    expect(screen.getByTestId("tile-c1")).toHaveClass("seeking");
    fireEvent(v1, new Event("seeked"));
    expect(screen.getByTestId("tile-c1")).not.toHaveClass("seeking");
  });

  it("a proxy that fails to load says so and can be retried", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    fireEvent.pointerDown(screen.getByTestId("tracks"), { clientX: 300, pointerId: 1 }); // 600 s, inside Cam 1
    fireEvent.pointerUp(window, { clientX: 300, pointerId: 1 });
    const v1 = document.querySelector('video[aria-label="Cam 1, Wide"]') as HTMLVideoElement;
    const load = vi.spyOn(v1, "load");
    fireEvent(v1, new Event("error"));
    const tile = screen.getByTestId("tile-c1");
    expect(within(tile).getByText("Couldn't load the proxy.")).toBeInTheDocument();
    fireEvent.click(within(tile).getByRole("button", { name: "Retry" }));
    expect(load).toHaveBeenCalled();
    expect(within(tile).queryByText("Couldn't load the proxy.")).toBeNull();
  });

  it("a proxy still building says it will play when ready", async () => {
    const p = set012();
    p.cameras[0].recordings[0].proxy_path = null;
    a.getProject.mockResolvedValue(p);
    a.projectJobs.mockResolvedValue([job("jp", { kind: "proxy", target: "r1", status: "running" })]);
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    fireEvent.keyDown(window, { key: "ArrowDown" }); // 50 s
    fireEvent.keyDown(window, { key: "ArrowDown" }); // 100 s: Cam 1 starts
    expect(within(screen.getByTestId("tile-c1")).getByText("Proxy is still building. It will play when it's ready.")).toBeInTheDocument();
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

  it("Space does not toggle playback while the jobs popover is open", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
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
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    expect(play).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "k", code: "KeyK" });
    expect(pause).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
  });

  it("an external pause of the master (not ours) stops playback", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    act(() => {
      masterAudio().dispatchEvent(new Event("pause"));
    });
    expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
  });

  it("a master that fails to load disables Play with the reason and a retry", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    const load = vi.spyOn(masterAudio(), "load");
    act(() => {
      masterAudio().dispatchEvent(new Event("error"));
    });
    expect(screen.getByRole("button", { name: "Play" })).toBeDisabled();
    expect(screen.getByText("Couldn't load the master audio.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(load).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Play" })).toBeEnabled();
  });

  it("says when the master is buffering while playing", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    act(() => {
      masterAudio().dispatchEvent(new Event("waiting"));
    });
    expect(screen.getByText("Buffering master…")).toBeInTheDocument();
    act(() => {
      masterAudio().dispatchEvent(new Event("playing"));
    });
    expect(screen.queryByText("Buffering master…")).toBeNull();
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
    // view 0..1000 s: the block starts at 100 px and runs off the right edge (clipped at it)
    expect(b).toHaveStyle({ left: "100px", width: "900px" });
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

  it("pinch or ⌘ + wheel zooms around the pointer; shift + wheel pans; a plain wheel scrolls the page", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    const tracks = screen.getByTestId("tracks");
    const b = within(lane("Cam 1")).getByRole("button", { name: /GX010021/ });
    // a plain vertical wheel scrolls the page: no zoom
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
  it("soft gate when recordings need attention, with a way to Sync", async () => {
    renderScreen();
    const notice = await screen.findByText(/1 needs review · 1 needs offset\./);
    expect(within(notice.closest(".notice") as HTMLElement).getByRole("link", { name: "Go to Sync" })).toHaveAttribute("href", "/p/p1/sync");
  });

  it("no soft gate when everything is synced", async () => {
    a.getProject.mockResolvedValue(project({ master_audio: { ...media("/m.wav"), duration_s: 2000 }, cameras: [cam("Cam 1", [rec("r1")], "c1")], sync: { r1: placed(0) } }));
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    expect(screen.queryByText(/need review|needs review|needs offset/)).toBeNull();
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
    expect(screen.getAllByText("Master audio is offline. Connect the drive.").length).toBeGreaterThan(0);
    expect(screen.getByTestId("master-lane")).toHaveClass("hatch-offline");
  });

  it("no cameras: invites adding footage; the master lane still renders", async () => {
    a.getProject.mockResolvedValue(set012({ cameras: [], sync: {} }));
    renderScreen();
    const empty = await screen.findByText(/Nothing on the timeline yet\./);
    expect(empty.closest(".notice")).not.toBeNull();
    // above the transport
    expect(empty.compareDocumentPosition(screen.getByRole("timer")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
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
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    fireEvent.keyDown(window, { key: "Home" });
    expect(readout()).toHaveTextContent(`${MINUS}${formatTimecode(60, FPS)}`);
    expect(playhead()).toHaveAttribute("aria-valuemin", "-60");
    const v1 = document.querySelector("video") as HTMLVideoElement;
    expect(v1.currentTime).toBeCloseTo(0);
    expect(masterAudio().currentTime).toBe(0);
  });

  it("⇧Home / ⇧End go to the master's ends, End to the extent's end", async () => {
    a.getProject.mockResolvedValue(prePost());
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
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
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    fireEvent.keyDown(window, { key: "ArrowUp" });
    expect(readout()).toHaveTextContent(`${MINUS}${formatTimecode(60, FPS)}`);
  });

  it("dims the ruler and master lane outside the master", async () => {
    a.getProject.mockResolvedValue(prePost());
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    const pre = screen.getByTestId("master-lane").querySelector(".outside-master") as HTMLElement;
    expect(pre).not.toBeNull();
    expect(parseFloat(pre.style.width)).toBeCloseTo((60 / 2120) * 1000, 0);
  });
});

describe("Timeline: followers are not jolted by re-renders", () => {
  it("a job event (lanes recomputed) does not seek the cameras; a sync change does", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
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
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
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
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Play" }));
    });
    expect(await screen.findByText("Couldn't play the master audio. Press Play to try again.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Play" })).toBeEnabled();
  });

  it("a removed recording's media is released", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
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
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    for (let i = 0; i < 8; i++) fireEvent.keyDown(window, { key: "=" }); // 2000 s / 256 ≈ 7.8 s
    const ruler = screen.getByTestId("ruler");
    expect(within(ruler).getAllByText(/^;\d\d$/).length).toBeGreaterThan(0);
    expect(ruler.querySelectorAll(".frame-line").length).toBeGreaterThan(100);
  });

  it("a manual pan turns auto-follow off and shows a Follow button that turns it back on", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    fireEvent.keyDown(window, { key: "=" });
    expect(screen.queryByRole("button", { name: "Follow playhead" })).toBeNull();
    fireEvent.wheel(screen.getByTestId("tracks"), { deltaX: 300 });
    fireEvent.click(screen.getByRole("button", { name: "Follow playhead" }));
    expect(screen.queryByRole("button", { name: "Follow playhead" })).toBeNull();
    // the view came back to the playhead (0 s): Cam 1's block (100 s) is at 100 px again
    expect(within(lane("Cam 1")).getByRole("button", { name: /GX010021/ })).toHaveStyle({ left: "100px" });
  });

  it("the zoom slider says how much time is visible", async () => {
    renderScreen();
    await screen.findByRole("group", { name: "Cam 1 lane" });
    expect(screen.getByRole("slider", { name: "Zoom" })).toHaveAttribute("aria-valuetext", "2000.0 s visible");
  });
});

describe("Timeline: step from the step bar", () => {
  beforeEach(() => {
    // the tabs sit in the edit panel: give it an (empty) edit and an empty clip list
    a.getEdit.mockResolvedValue({ status: "none", edit: null, settings: { energy: 1, ratios: {}, part_overrides: [] }, effects: FX, footage: {}, blocked_reason: null, warning: null });
    vi.spyOn(api, "getClips").mockResolvedValue({ clips: [] });
  });
  const renderAt = (path: string) =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <App />
        <Where />
      </MemoryRouter>,
    );

  it("each step route renders the Timeline; /clips shows the Clips tab, the other three the Edit tab", async () => {
    for (const [step, tab] of [["drops", "Edit"], ["cuts", "Edit"], ["motion", "Edit"], ["clips", "Clips"]]) {
      const { unmount } = renderAt(`/p/p1/${step}`);
      expect(await screen.findByRole("tab", { name: tab })).toHaveAttribute("aria-selected", "true");
      expect(screen.getByRole("group", { name: "Cam 1 lane" })).toBeInTheDocument();
      unmount();
    }
  });

  it("an old ?step=clips link opens the Clips tab; /timeline opens Drops on the Edit tab", async () => {
    const { unmount } = renderAt("/p/p1/timeline?step=clips");
    expect(await screen.findByRole("tab", { name: "Clips" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/clips");
    unmount();
    renderAt("/p/p1/timeline");
    expect(await screen.findByRole("tab", { name: "Edit" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/drops");
  });

  it("switching steps keeps the same screen: the edit is loaded once and the playhead stays", async () => {
    renderAt("/p/p1/drops");
    await screen.findByRole("tab", { name: "Edit" });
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

  it("⇧C from Clips goes back to the last other step (Drops by default); ⌥6 then shows Clips again", async () => {
    renderAt("/p/p1/clips");
    expect(await screen.findByRole("tab", { name: "Clips" })).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(window, { code: "KeyC", key: "C", shiftKey: true });
    expect(await screen.findByRole("tab", { name: "Edit" })).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/drops"));
    expect(screen.getByRole("link", { name: "Drops" })).toHaveAttribute("aria-current", "page");
    fireEvent.keyDown(window, { code: "Digit6", key: "º", altKey: true });
    await waitFor(() => expect(screen.getByRole("tab", { name: "Clips" })).toHaveAttribute("aria-selected", "true"));
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/clips");
  });

  it("clicking the Clips tab goes to /clips; the Edit tab goes back to the step you were on", async () => {
    renderAt("/p/p1/cuts");
    fireEvent.click(await screen.findByRole("tab", { name: "Clips" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/clips"));
    expect(screen.getByRole("tab", { name: "Clips" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("tab", { name: "Edit" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/cuts"));
    expect(screen.getByRole("tab", { name: "Edit" })).toHaveAttribute("aria-selected", "true");
    // Motion from the step bar, then Clips and back: Motion
    fireEvent.click(screen.getByRole("link", { name: "Motion" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Clips" }));
    fireEvent.keyDown(window, { code: "KeyC", key: "C", shiftKey: true });
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/motion"));
  });

  it("clicking Clips in the step bar while on the Timeline switches to the Clips tab", async () => {
    renderAt("/p/p1/drops");
    expect(await screen.findByRole("tab", { name: "Edit" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("link", { name: "Clips" }));
    expect(await screen.findByRole("tab", { name: "Clips" })).toHaveAttribute("aria-selected", "true");
  });
});
