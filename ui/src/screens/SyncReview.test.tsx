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

const grid = () => screen.getByRole("grid", { name: "Recordings" });
const rows = () => within(grid()).getAllByRole("row").slice(1);
/** A recording's card, by its camera's name (the list is in camera order, then time: never by urgency). */
const rowOf = (camera: string) => rows().find((r) => within(r).queryByText(camera))!;
const inspector = () => screen.getByRole("region", { name: /inspector/i });
const strip = () => screen.getByRole("region", { name: "Next step" });
/** Details is always shown now (no fold to open). */
const openDetails = async () => {};
/** Loaded. */
const ready = async () => {
  await screen.findByRole("button", { name: "Play" });
};
/** Nudge with the keys (the inspector has no nudge buttons): ⌥→ / ⌥← one frame, with ⇧ 10 ms. */
const nudgeKey = async (later = true, small = false) => {
  await screen.findByRole("button", { name: "Play" });
  const arrow = later ? "{ArrowRight}" : "{ArrowLeft}";
  await userEvent.keyboard(small ? `{Alt>}{Shift>}${arrow}{/Shift}{/Alt}` : `{Alt>}${arrow}{/Alt}`);
};
/** Runs an item of the inspector's ⋯ Recording actions menu. */
const recordingAction = async (name: string) => {
  await userEvent.click(within(inspector()).getByRole("button", { name: "Recording actions" }));
  await userEvent.click(screen.getByRole("menuitem", { name }));
};
// a variable path: Vite rewrites a literal new URL(..., import.meta.url) into a served asset URL
const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
/** The inspector's text outside Fine-tune and Details (folded content is still in textContent). */
const mainText = () => {
  const c = inspector().cloneNode(true) as HTMLElement;
  c.querySelectorAll(".fine-tune, .sync-details, .sr-only").forEach((d) => d.remove());
  return c.textContent ?? "";
};
/** The header's "Sync all again…": a plain button (one action is never a menu). */
const syncAllAgain = async () => screen.findByRole("button", { name: "Sync all again…" });
const onePrimary = () => expect(document.querySelectorAll(".btn.primary")).toHaveLength(1);
/** A master as long as a set (the fixture's is 100 s), so the master time can move around 10 minutes in. */
const longMaster = (p: Project): Project => ({ ...p, master_audio: { ...p.master_audio!, duration_s: 3600 } });
const allChecked = () => set012({ sync: { r1: cam1Sync, r2: { ...cam2Sync, status: "ok" }, r3: { ...sync("manual", 1), offset_s: -7 } } });

describe("Sync review: table", () => {
  it("lists the cameras in their own order and opens the one that needs you most", async () => {
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    const r = rows();
    // the cameras as on Import, whatever each needs: a card never moves because of its status
    expect(within(r[0]).getByText("Cam 1")).toBeInTheDocument();
    expect(within(r[1]).getByText("Cam 2")).toBeInTheDocument();
    expect(within(r[1]).getByText("Needs a listen")).toBeInTheDocument();
    expect(within(r[2]).getByText("Cam 3")).toBeInTheDocument();
    expect(within(r[2]).getByText("Line up by hand")).toBeInTheDocument();
    // the one opened first is the one that needs you most
    expect(r[2]).toHaveAttribute("aria-selected", "true");
  });

  it("has the columns Camera · Recording · Status · Starts (· Check), in plain words", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r2: { ...cam2Sync, reasons: [{ code: "low_agreement", short: "Weak match", detail: "d", level: "warn" }] } } }));
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    expect(within(grid()).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Camera", "Recording", "Status", "Starts", "Check"]);
    const r2 = rowOf("Cam 2");
    // the full start is there for screen readers; a card shows it short once synced
    expect(within(r2).getByText(/1:00\.7 before the master/)).toBeInTheDocument();
    expect(r2).toHaveTextContent(/GX010044 \+1/);
    expect(within(rowOf("Cam 1")).getByText(/1:04\.7 before the master/)).toBeInTheDocument();
    expect(within(rowOf("Cam 1")).getByText(/1:04\.7 early/)).toBeInTheDocument();
    // Check speaks only for a row that needs you: a synced row has none
    expect(within(rowOf("Cam 1")).queryByText("Sounds right")).toBeNull();
    expect(rowOf("Cam 1").querySelector(".check-cell")).toBeNull();
    expect(within(rowOf("Cam 2")).getByText("Weak match")).toBeInTheDocument();
    // no ppm, drift, confidence or windows in the list
    expect(grid().textContent).not.toMatch(/ppm|%|windows/);
    // needs offset: no start yet
    expect(rowOf("Cam 3").textContent).not.toMatch(/the master|early|late/);
  });

  it("Starts reads 'With the master' at 0; with every row settled, Check has nothing to say and goes", async () => {
    a.getProject.mockResolvedValue(
      project({
        cameras: [cam("Cam 1", [rec("r1")], "c1"), cam("Cam 2", [rec("r2")], "c2")],
        sync: { r1: fitted({ offset_s: 0 }), r2: { ...sync("manual", 1), offset_s: 7.25 } },
      }),
    );
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    expect(within(rowOf("Cam 2")).getByText(/7\.3 s after the master/)).toBeInTheDocument();
    expect(within(rowOf("Cam 2")).getByText(/7\.3 s late/)).toBeInTheDocument();
    expect(within(rowOf("Cam 2")).queryByText("Lined up by you")).toBeNull();
    expect(within(grid()).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Camera", "Recording", "Status", "Starts"]);
    // a card: its picture and one main cell, with no Check line
    rows().forEach((r) => expect(r.querySelectorAll("td")).toHaveLength(2));
    rows().forEach((r) => expect(r.querySelector(".check-cell")).toBeNull());
    expect(within(rowOf("Cam 1")).getAllByText(/With the master/).length).toBeGreaterThan(0);
  });

  it("a camera with no sound says so in Check", async () => {
    const p = set012();
    p.cameras[2].recordings[0].media = p.cameras[2].recordings[0].media.map((m) => ({ ...m, has_audio: false }));
    a.getProject.mockResolvedValue(p);
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    expect(within(rowOf("Cam 3")).getByText("No sound on this camera")).toBeInTheDocument();
  });

  it("?rec= preselects a recording", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("grid", { name: "Recordings" });
    expect(rowOf("Cam 1")).toHaveAttribute("aria-selected", "true");
    expect(within(inspector()).getByRole("heading", { name: /Cam 1/ })).toBeInTheDocument();
  });

  it("↓ and ⇧N move the selection without re-sorting", async () => {
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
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
    await screen.findByRole("grid", { name: "Recordings" });
    expect(within(rowOf("Cam 1")).getByText("Syncing…")).toBeInTheDocument();
    expect(within(rowOf("Cam 1")).getByRole("progressbar")).toBeInTheDocument();
  });

  it("invites the user to Import when there are no recordings", async () => {
    a.getProject.mockResolvedValue(project());
    renderScreen();
    expect(await screen.findByRole("heading", { name: "No footage yet" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to Import" })).toHaveAttribute("href", "/p/p1/import");
  });

  it("asks for the master when it is unset, and Continue goes through the soft gate", async () => {
    a.getProject.mockResolvedValue(set012({ master_audio: null }));
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    expect(strip()).toHaveTextContent("Set the master audio first");
    expect(strip()).toHaveTextContent("Every camera syncs to it.");
    expect(within(strip()).getByRole("link", { name: "Go to Import" })).toHaveAttribute("href", "/p/p1/import");
    expect(await syncAllAgain()).toBeDisabled();
    const cont = within(strip()).getByRole("button", { name: "Continue to Drops" });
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
    await screen.findByRole("button", { name: "Play" });
    await userEvent.keyboard("b"); // Beats is the default view
    const masterT = -64.68 + 130 * (1 - 17.8e-6);
    await waitFor(() => expect(a.waveform).toHaveBeenCalledWith("p1", "r1", expect.any(Number), expect.any(Number), expect.any(Number)));
    const m = a.waveform.mock.calls.find((c) => c[1] === "master")!;
    expect(m[2]).toBeCloseTo(masterT - 2, 6);
    expect(m[3]).toBeCloseTo(masterT + 2, 6);
    const c = a.waveform.mock.calls.find((x) => x[1] === "r1")!;
    expect(c[2]).toBeCloseTo(128, 3);
    expect(c[3]).toBeCloseTo(132, 3);
    expect(screen.getByRole("img", { name: /Master and Cam 1 waveforms, 4 s around/ })).toBeInTheDocument();
  });

  it("says when the beats can't load and tries again", async () => {
    a.getEnvelope.mockRejectedValue(new ApiError(422, "envelope_failed", "boom"));
    renderScreen("/p/p1/sync?rec=r1");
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
    await waitFor(() => expect(screen.getByRole("grid", { name: "Recordings" })).toHaveTextContent("1:04.6 before the master"));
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

  it("rolls back and offers Retry when a nudge fails", async () => {
    a.nudge.mockRejectedValueOnce(new ApiError(500, "boom", "disk full"));
    renderScreen("/p/p1/sync?rec=r1");
    await nudgeKey();
    expect(await screen.findByText("Move didn't save. disk full")).toBeInTheDocument();
    expect(screen.getByRole("grid", { name: "Recordings" })).toHaveTextContent("1:04.7 before the master"); // rolled back
    a.nudge.mockResolvedValue({ ...cam1Sync, nudge_s: FRAME });
    await userEvent.click(within(inspector()).getByRole("button", { name: "Try again" }));
    expect(a.nudge).toHaveBeenLastCalledWith("p1", "r1", FRAME);
    await waitFor(() => expect(screen.queryByText("Move didn't save. disk full")).not.toBeInTheDocument());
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
    await userEvent.click(await screen.findByRole("button", { name: "Accept as synced" }));
    expect(a.acceptSync).toHaveBeenCalledWith("p1", "r2");
    await waitFor(() => expect(within(rowOf("Cam 2")).getByText("Synced")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Accept as synced" })).not.toBeInTheDocument();
  });

  it("audition toggles with Space and plays both clips cut by the engine", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    const btn = await screen.findByRole("button", { name: "Play" });
    expect(screen.queryByText(/L master · R/)).toBeNull(); // no legend line under Play
    expect(screen.getByRole("button", { name: "Loop", hidden: true })).toHaveAttribute("aria-pressed", "true");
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
    expect(await screen.findByRole("button", { name: "Play" })).toBeInTheDocument();
    expect(screen.queryByText("Master only, both ears")).toBeNull();
    expect(screen.queryByText(/L master · R/)).toBeNull();
  });

  it("disables audition with the reason when the master is offline", async () => {
    a.getProject.mockResolvedValue(set012({ master_offline: true }));
    renderScreen("/p/p1/sync?rec=r1");
    expect(await screen.findByRole("button", { name: "Play" })).toBeDisabled();
    expect(within(inspector()).getByText("Master audio is offline")).toBeInTheDocument();
  });
});

describe("Sync: line up a camera with no audio", () => {
  beforeEach(() => {
    a.getProject.mockResolvedValue(longMaster(set012()));
  });
  const lineUp = () => screen.getByRole("button", { name: "These line up" });
  const camBar = () => within(inspector()).getByRole("slider", { name: "Camera time" });
  const masterBar = () => within(inspector()).getByRole("slider", { name: "Master time" });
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
    expect(inspector()).toHaveTextContent(/move the master to where you hear it/i);
    expect(within(inspector()).getByLabelText("Cam 3 frame")).toBeInTheDocument();
    expect(camBar()).toBeInTheDocument();
    // no ◀ ▶ step buttons: ← → on the time bar step a frame
    expect(within(inspector()).queryByRole("button", { name: "Camera back 1 frame" })).toBeNull();
    expect(masterBar()).toBeInTheDocument();
    expect(within(inspector()).getByRole("button", { name: "Play from here" })).toBeInTheDocument();
    expect(within(inspector()).queryByRole("button", { name: /Accept as synced/ })).toBeNull();
    expect(within(inspector()).queryByRole("button", { name: /Move Cam 3/ })).toBeNull();
    expect(within(inspector()).queryByRole("button", { name: "Back to listening" })).toBeNull();
    expect(lineUp()).toHaveClass("primary");
    onePrimary();
  });

  it("'These line up' waits until both the camera and the master have moved, and says so", async () => {
    renderScreen();
    await screen.findByRole("slider", { name: "Camera time" });
    expect(lineUp()).toBeDisabled();
    expect(within(inspector()).getByText("Move both to the same moment first.")).toBeInTheDocument();
    camBar().focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(lineUp()).toBeDisabled();
    masterBar().focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(lineUp()).toBeEnabled();
    expect(within(inspector()).queryByText("Move both to the same moment first.")).toBeNull();
  });

  it("the camera scrub moves the picture: ← → step one frame", async () => {
    renderScreen();
    await screen.findByRole("slider", { name: "Camera time" });
    expect(caption()).toMatch(/^camera 0:10:00\.000/);
    camBar().focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(caption()).toMatch(/^camera 0:10:00\.033/);
    await userEvent.keyboard("{ArrowRight}");
    expect(caption()).toMatch(/^camera 0:10:00\.067/);
    await userEvent.keyboard("{ArrowLeft}");
    expect(caption()).toMatch(/^camera 0:10:00\.033/);
    await userEvent.keyboard("{ArrowLeft}");
    expect(caption()).toMatch(/^camera 0:10:00\.000/);
  });

  it("'These line up' saves master minus camera, says where the camera will start, then 'Lined up.' and Next to review", async () => {
    linedUpR3();
    renderScreen();
    await screen.findByRole("slider", { name: "Camera time" });
    masterBar().focus();
    await userEvent.keyboard("{PageUp}{PageUp}{PageUp}{PageUp}{PageUp}{PageUp}{PageUp}");
    expect(within(inspector()).getByText(/^master 0:10:07\.000/)).toBeInTheDocument();
    camBar().focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(within(inspector()).getByText("The camera will start 7.0 s after the master.")).toBeInTheDocument();
    await userEvent.click(lineUp());
    expect(a.setManualOffset).toHaveBeenCalledWith("p1", "r3", expect.closeTo(7 - FRAME, 6));
    expect(await within(inspector()).findByText("Lined up.")).toBeInTheDocument();
    expect(within(inspector()).getByRole("button", { name: /^Next to review: Cam 2/ })).toHaveClass("primary");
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
    expect(within(inspector()).getByText("The camera will start 7.0 s before the master.")).toBeInTheDocument();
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

  it("'Type an offset instead' holds the typed field, which validates and saves", async () => {
    linedUpR3();
    renderScreen();
    const toggle = await screen.findByRole("button", { name: /Type an offset instead/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(toggle);
    const input = screen.getByLabelText("Offset (master time at recording start)");
    expect(within(inspector()).getByText("Negative if the camera started before the master.")).toBeInTheDocument();
    await userEvent.type(input, "7.25.1");
    await userEvent.tab();
    expect(screen.getByText("Use H:MM:SS.mmm, e.g. -0:00:07.250")).toBeInTheDocument();
    expect(input).toHaveAccessibleDescription(/Use H:MM:SS.mmm/);
    await userEvent.clear(input);
    await userEvent.type(input, "-0:00:07.250");
    await userEvent.click(screen.getByRole("button", { name: "Set offset" }));
    expect(a.setManualOffset).toHaveBeenCalledWith("p1", "r3", -7.25);
    await waitFor(() => expect(within(rowOf("Cam 3")).getByText("Set by hand")).toBeInTheDocument());
    expect(within(inspector()).getByText("Lined up.")).toBeInTheDocument();
  });

  it("M opens the typed field with focus", async () => {
    renderScreen();
    await screen.findByRole("slider", { name: "Camera time" });
    expect(screen.queryByLabelText("Offset (master time at recording start)")).not.toBeVisible();
    await userEvent.keyboard("m");
    expect(screen.getByLabelText("Offset (master time at recording start)")).toHaveFocus();
  });

  it("on a camera with audio, M shows the same flow in place of listening, Accept hidden; Back to listening returns", async () => {
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("button", { name: "Play" });
    expect(screen.queryByRole("slider", { name: "Camera time" })).toBeNull();
    await userEvent.keyboard("m");
    expect(screen.getByLabelText("Offset (master time at recording start)")).toHaveFocus();
    expect(camBar()).toBeInTheDocument();
    expect(within(inspector()).queryByRole("button", { name: /Accept as synced/ })).toBeNull();
    expect(within(inspector()).queryByRole("button", { name: "Play" })).toBeNull();
    expect(within(inspector()).queryByRole("button", { name: /Move Cam 2/ })).toBeNull();
    expect(lineUp()).toHaveClass("primary");
    onePrimary();
    await userEvent.click(within(inspector()).getByRole("button", { name: "Back to listening" }));
    expect(within(inspector()).getByRole("button", { name: /Accept as synced/ })).toBeInTheDocument();
    expect(screen.queryByRole("slider", { name: "Camera time" })).toBeNull();
  });

  it("with the flow open, ⇧↵ does not accept the fit behind it and ⌥→ does not nudge; both say why", async () => {
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("button", { name: "Play" });
    await userEvent.keyboard("m");
    camBar().focus();
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(a.acceptSync).not.toHaveBeenCalled();
    expect(inspector()).toHaveTextContent("Go back to listening to accept.");
    await userEvent.keyboard("{Alt>}{ArrowRight}{/Alt}");
    expect(a.nudge).not.toHaveBeenCalled();
    expect(inspector()).toHaveTextContent("Nudges are off while lining up by hand.");
    expect(camBar()).toBeInTheDocument();
  });

  it("on a camera that must be lined up, ⇧↵ says there is nothing to accept (no listening to go back to)", async () => {
    renderScreen();
    const bar = await screen.findByRole("slider", { name: "Camera time" });
    bar.focus();
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(a.acceptSync).not.toHaveBeenCalled();
    expect(inspector()).toHaveTextContent("Nothing to accept here.");
    expect(inspector()).not.toHaveTextContent("Go back to listening to accept.");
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
    expect(within(inspector()).getByText("Master audio is offline")).toBeInTheDocument();
  });

  it("a silent camera already lined up, reopened with M, offers Close (not Back to listening)", async () => {
    const p = longMaster(set012({ sync: { ...set012().sync, r3: { ...sync("manual", 1), offset_s: -7 } } }));
    p.cameras[2].recordings[0].media = [{ ...p.cameras[2].recordings[0].media[0], has_audio: false }];
    a.getProject.mockResolvedValue(p);
    renderScreen("/p/p1/sync?rec=r3");
    await screen.findByRole("button", { name: "Play" });
    await userEvent.keyboard("m");
    expect(within(inspector()).queryByRole("button", { name: "Back to listening" })).toBeNull();
    within(inspector()).getByRole("slider", { name: "Camera time" }).focus();
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(inspector()).toHaveTextContent("Nothing to accept here.");
    expect(a.acceptSync).not.toHaveBeenCalled();
    await userEvent.click(within(inspector()).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("slider", { name: "Camera time" })).toBeNull();
  });

  it("the camera time starts on the recording even when the spot maps past its end", async () => {
    const p = longMaster(set012());
    p.cameras[1].recordings[0].duration_s = 80; // its check point sits at 100 s into the recording
    a.getProject.mockResolvedValue(p);
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("button", { name: "Play" });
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
    expect(within(inspector()).queryByRole("button", { name: /Accept as synced/ })).toBeNull();
  });
});

describe("Sync: the preview frame", () => {
  it("a preview that fails to load says so and Try again reloads it without changing the row", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("button", { name: "Play" });
    const video = within(inspector()).getByLabelText("Cam 1 frame") as HTMLVideoElement;
    const src = video.getAttribute("src");
    fireEvent.error(video);
    expect(within(inspector()).getByText("Couldn't load the preview.")).toBeInTheDocument();
    expect(within(inspector()).queryByLabelText("Cam 1 frame")).toBeNull();
    await userEvent.click(within(inspector()).getByRole("button", { name: "Try again" }));
    expect(within(inspector()).queryByText("Couldn't load the preview.")).toBeNull();
    const again = within(inspector()).getByLabelText("Cam 1 frame");
    expect(again).not.toBe(video);
    expect(again.getAttribute("src")).not.toBe(src);
    expect(again.getAttribute("src")).toContain(src!);
    expect(inspector()).toHaveAccessibleName("Inspector, Cam 1");
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/sync?rec=r1");
  });

  it("with no preview made yet, the slate says 'No preview yet.' (no 'proxy')", async () => {
    const p = set012();
    p.cameras[0].recordings[0].proxy_path = null;
    a.getProject.mockResolvedValue(p);
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("button", { name: "Play" });
    expect(within(inspector()).getByText("No preview yet.")).toBeInTheDocument();
    expect(inspector()).not.toHaveTextContent(/proxy/i);
  });

  it("a listen that can't play says so in plain words", async () => {
    player.start.mockRejectedValue(new Error("decode"));
    renderScreen("/p/p1/sync?rec=r1");
    await userEvent.click(await screen.findByRole("button", { name: "Play" }));
    expect(await within(inspector()).findByText("Couldn't play this. Check that the master audio and this camera's drive are connected.")).toBeInTheDocument();
    expect(inspector()).not.toHaveTextContent(/proxy|audition/i);
  });
});

describe("Sync: header and next-step strip", () => {
  it("is titled Sync, with no count badges (the step bar carries the count)", async () => {
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    expect(screen.getByRole("heading", { level: 1, name: "Sync" })).toBeInTheDocument();
    expect(screen.queryByText("1 needs offset")).toBeNull();
    expect(screen.queryByText("1 synced")).toBeNull();
  });

  it("while recordings need you, the strip says so and has no primary; Continue is a plain button with the soft gate", async () => {
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    expect(strip()).toHaveTextContent("1 recording needs lining up by hand, 1 needs a listen");
    expect(strip()).toHaveTextContent("Play each one. If the master and the camera sound like one track, accept it.");
    expect(strip().querySelector(".btn.primary")).toBeNull();
    const cont = within(strip()).getByRole("button", { name: "Continue to Drops" });
    expect(cont).toBeEnabled();
    expect(cont).toHaveClass("btn");
    expect(cont).not.toHaveClass("primary");
  });

  it("only listening left: 'N recordings need a listen.'", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { r1: { ...cam1Sync, status: "needs_review" }, r2: cam2Sync, r3: sync("manual", 1) } }));
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    expect(strip()).toHaveTextContent("2 recordings need a listen");
  });

  it("while recordings are syncing, Continue is disabled with the visible reason; ⌘↵ does nothing", async () => {
    a.getProject.mockResolvedValue(allChecked());
    a.projectJobs.mockResolvedValue([job("j1", { kind: "sync", target: "r1", status: "running", progress: 0.4 })]);
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    expect(strip()).toHaveTextContent("Syncing 1 recording…");
    expect(strip()).toHaveTextContent("You can listen to the ones that are done.");
    const cont = within(strip()).getByRole("button", { name: "Continue to Drops" });
    expect(cont).toBeDisabled();
    expect(cont).toHaveAccessibleDescription("Waiting for sync");
    expect(within(strip()).getByText("Waiting for sync")).toBeVisible();
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/sync");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("with recordings never synced, Sync all is the strip's one primary and Continue is disabled with the reason", async () => {
    a.getProject.mockResolvedValue(set012({ sync: {} }));
    a.resync.mockResolvedValue([]);
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    expect(strip()).toHaveTextContent("3 recordings not synced yet.");
    expect(strip()).toHaveTextContent("Sync all to start.");
    const cont = within(strip()).getByRole("button", { name: "Continue to Drops" });
    expect(cont).toBeDisabled();
    expect(cont).toHaveAccessibleDescription("3 recordings not synced yet.");
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/sync");
    // no result yet: the header has no Sync all of its own
    expect(screen.queryByRole("button", { name: /Sync all again/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Sync actions" })).toBeNull();
    onePrimary();
    const all = within(strip()).getByRole("button", { name: "Sync all" });
    expect(all).toHaveClass("btn", "primary");
    await userEvent.click(all);
    expect(a.resync).toHaveBeenCalledWith("p1");
  });

  it("a running sync blocks Continue even while a recording needs a listen; ⌘↵ does nothing", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { r1: cam1Sync, r2: cam2Sync, r3: { ...sync("manual", 1), offset_s: -7 } } }));
    a.projectJobs.mockResolvedValue([job("j1", { kind: "sync", target: "r1", status: "running", progress: 0.4 })]);
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    expect(strip()).toHaveTextContent("1 recording needs a listen");
    expect(strip()).toHaveTextContent("Syncing 1 recording…");
    const cont = within(strip()).getByRole("button", { name: "Continue to Drops" });
    expect(cont).toBeDisabled();
    expect(cont).toHaveAccessibleDescription("Waiting for sync");
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/sync");
  });

  it("a failed sync is counted as couldn't sync, not as a listen", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { r1: cam1Sync, r2: cam2Sync, r3: { ...sync("manual", 1), offset_s: -7 } } }));
    a.projectJobs.mockResolvedValue([job("j1", { kind: "sync", target: "r1", status: "failed", error: "boom" })]);
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    expect(strip()).toHaveTextContent("1 recording needs a listen, 1 couldn't sync");
    expect(strip()).toHaveTextContent("Play each one and accept it if it sounds right. For the ones that couldn't sync, press Try again.");
    expect(within(strip()).getByRole("button", { name: "Continue to Drops" })).toBeEnabled();
  });

  it("a failed sync (no result) beside a never-synced one: the header offers Sync all", async () => {
    // r2's sync failed and left no result; r1 and r3 never synced
    a.projectJobs.mockResolvedValue([job("j1", { kind: "sync", target: "r2", status: "failed", error: "boom" })]);
    a.getProject.mockResolvedValue(set012({ sync: {} }));
    a.resync.mockResolvedValue([]);
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    expect(strip()).toHaveTextContent("couldn't sync");
    expect(within(strip()).queryByRole("button", { name: "Sync all" })).toBeNull();
    const head = screen.getByRole("heading", { level: 1, name: "Sync" }).parentElement!;
    const all = within(head).getByRole("button", { name: "Sync all" });
    expect(all).toBeEnabled();
    await userEvent.click(all);
    expect(a.resync).toHaveBeenCalledWith("p1");
  });

  it("a never-synced recording that is offline does not block: it goes through the soft gate", async () => {
    const p = set012({ sync: { r1: cam1Sync, r2: { ...cam2Sync, status: "ok" } } });
    p.cameras[2].recordings[0].offline = true;
    a.getProject.mockResolvedValue(p);
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    expect(strip()).toHaveTextContent("1 recording can't sync");
    const cont = within(strip()).getByRole("button", { name: "Continue to Drops" });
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

  it("when all are checked, Continue to Drops is the one primary and goes to Drops", async () => {
    a.getProject.mockResolvedValue(allChecked());
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    expect(strip()).toHaveTextContent("Every camera synced");
    expect(strip()).toHaveTextContent("Every camera lines up with the master. Next, check where the drops land.");
    onePrimary();
    const cont = within(strip()).getByRole("button", { name: "Continue to Drops" });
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
    expect(dialog).toHaveTextContent("2 recordings1 recording's moves replaced1 offset set by hand kept");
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
    await waitFor(() => expect(within(rows()[0]).getByText("Needs a listen")).toBeInTheDocument());
    expect(within(rows()[0]).getByText("Cam 1")).toBeInTheDocument();
  });

  it("Continue is a soft gate listing what each recording still needs, one short line each; Check them is the safe default", async () => {
    renderScreen();
    await userEvent.click(await screen.findByRole("button", { name: "Continue to Drops" }));
    const dialog = screen.getByRole("dialog", { name: /still needs? you$/ });
    expect(dialog).toHaveAccessibleName("2 cameras still need you");
    expect(dialog).toHaveTextContent("Cam 2 · listenCam 3 · line up");
    expect(dialog).not.toHaveTextContent(/review/i);
    expect(within(dialog).getByRole("button", { name: "Check them" })).toHaveFocus();
    await userEvent.click(within(dialog).getByRole("button", { name: "Continue" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/drops");
  });

  it("⌘↵ opens the same soft gate while recordings need you; Check them goes to the first one", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("grid", { name: "Recordings" });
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
    expect(await screen.findByText("Every camera synced")).toBeInTheDocument();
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
    await screen.findByRole("grid", { name: "Recordings" });
    expect(screen.queryByRole("listbox", { name: "Check points", hidden: true })).not.toBeInTheDocument();
    a.getProject.mockResolvedValue(set012());
    await act(async () => emit({ type: "project_changed", project_id: "p1" }));
    const list = await screen.findByRole("listbox", { name: "Check points", hidden: true });
    expect(within(list).getAllByRole("option", { hidden: true })[1]).toHaveAttribute("aria-selected", "true");
  });

  it("keeps the numbers in Details: how sure, drift, spots checked, the offset", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("button", { name: "Play" });
    expect(mainText()).not.toMatch(/confidence|ppm|How sure/);
    // how sure is on the badge; drift and spots are one footer line; every number is in its tooltip and for screen readers
    expect(within(inspector()).getByText(/97% sure/)).toBeInTheDocument();
    const foot = inspector().querySelector(".sync-foot")!;
    expect(foot).toHaveTextContent("Drift about 1 frame · 3 of 4 spots agree");
    expect(foot.getAttribute("title")).toMatch(/In numbers: offset −0:01:04\.680/);
    const dl = within(inspector()).getByLabelText("The numbers");
    expect(dl).toHaveTextContent("How sure97%");
    expect(dl).toHaveTextContent("DriftAbout 1 frame over the whole recording");
    expect(dl).toHaveTextContent("Spots checked3 of 4");
    // the unicode minus, as everywhere else on the screen
    expect(dl).toHaveTextContent(/In numbersoffset −0:01:04\.680 · moved 0 ms · −17\.8 ppm/);
    expect(dl).toHaveTextContent(/Listening span.*\(master\)/);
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
    await screen.findByRole("button", { name: "Accept as synced" });
    rowOf("Cam 2").focus();
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(a.acceptSync).not.toHaveBeenCalled();
    screen.getByRole("button", { name: "Accept as synced" }).focus();
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(a.acceptSync).toHaveBeenCalledWith("p1", "r2");
    expect(await screen.findByText("Accepted as synced.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(a.unacceptSync).toHaveBeenCalledWith("p1", "r2");
    expect(a.resyncOne).not.toHaveBeenCalled();
  });

  it("Accept waits for queued nudges", async () => {
    a.nudge.mockImplementation(() => new Promise(() => {}));
    renderScreen("/p/p1/sync?rec=r2");
    await nudgeKey();
    expect(screen.getByRole("button", { name: "Accept as synced" })).toBeDisabled();
  });

  it("after a failed nudge, Dismiss keeps the confirmed offset and refetches", async () => {
    a.nudge.mockResolvedValueOnce({ ...cam1Sync, nudge_s: FRAME }).mockRejectedValueOnce(new ApiError(500, "boom", "disk full"));
    renderScreen("/p/p1/sync?rec=r1");
    await nudgeKey();
    await nudgeKey();
    expect(await screen.findByText("Move didn't save. disk full")).toBeInTheDocument();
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
    const master = within(inspector()).getByRole("slider", { name: "Master time" });
    master.focus();
    await userEvent.keyboard("{PageUp}");
    expect(within(inspector()).getByText(/^master 0:10:01\.000/)).toBeInTheDocument();
    expect(a.setManualOffset).not.toHaveBeenCalled();
  });

  it("'These line up' over the engine's fit asks in plain words, naming the camera and where it will start", async () => {
    a.getProject.mockResolvedValue(longMaster(set012()));
    a.setManualOffset.mockResolvedValue({ ...sync("manual", 1), offset_s: 7 });
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    await recordingAction("Line up by hand");
    const master = within(inspector()).getByRole("slider", { name: "Master time" });
    master.focus();
    await userEvent.keyboard("{PageUp}{PageUp}{PageUp}{PageUp}{PageUp}{PageUp}{PageUp}");
    const camera = within(inspector()).getByRole("slider", { name: "Camera time" });
    camera.focus();
    await userEvent.keyboard("{ArrowRight}{ArrowLeft}");
    await userEvent.click(within(inspector()).getByRole("button", { name: "These line up" }));
    const dialog = screen.getByRole("dialog", { name: "Line up Cam 1 by hand?" });
    expect(dialog).toHaveTextContent(/The camera will start .* the master\. This replaces BoothSync's sync for this recording\. Sync it again to get that back\./);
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
    const input = screen.getByLabelText("Offset (master time at recording start)");
    await userEvent.clear(input);
    await userEvent.type(input, "-0:01:04.000");
    await userEvent.click(screen.getByRole("button", { name: "Set offset" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("This replaces BoothSync's sync for this recording. Sync it again to get that back.");
    expect(a.setManualOffset).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Set offset" }));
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
    a.getProject.mockResolvedValue(set012({ master_offline: true }));
    renderScreen();
    const item = await syncAllAgain();
    expect(item).toBeDisabled();
    expect(item).toHaveAccessibleDescription("Master audio is offline. Connect its drive.");
  });

  it("keeps Sync this recording again off while the master or the recording is offline, and says why", async () => {
    a.getProject.mockResolvedValue(set012({ master_offline: true }));
    const { unmount } = renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("button", { name: "Play" });
    await userEvent.click(within(inspector()).getByRole("button", { name: "Recording actions" }));
    let item = screen.getByRole("menuitem", { name: "Sync this recording again…" });
    expect(item).toBeDisabled();
    expect(item).toHaveAccessibleDescription("Master audio is offline. Connect its drive.");
    unmount();

    const base = set012();
    a.getProject.mockResolvedValue(set012({ cameras: base.cameras.map((c) => ({ ...c, recordings: c.recordings.map((r) => (r.id === "r1" ? { ...r, offline: true } : r)) })) }));
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("button", { name: "Play" });
    await userEvent.click(within(inspector()).getByRole("button", { name: "Recording actions" }));
    item = screen.getByRole("menuitem", { name: "Sync this recording again…" });
    expect(item).toBeDisabled();
    expect(item).toHaveAccessibleDescription("This recording is offline. Connect its drive.");
    expect(a.resyncOne).not.toHaveBeenCalled();
  });

  it("names the trace that failed and keeps the waveform", async () => {
    a.waveform.mockImplementation(async (_p, source) => {
      if (source === "master") return { peaks: [0, 0.5] };
      throw new ApiError(404, "not_found", "proxy not ready");
    });
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("button", { name: "Play" });
    await userEvent.keyboard("b");
    expect(await screen.findByText("Couldn't load the camera waveform.")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /waveforms/ })).toBeInTheDocument();
  });

  it("says when the camera is silent in the window", async () => {
    a.waveform.mockImplementation(async (_p, source) => ({ peaks: source === "master" ? [0, 0.5] : [0, 0] }));
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("button", { name: "Play" });
    await userEvent.keyboard("b");
    expect(await screen.findByText("No camera audio in this window")).toBeInTheDocument();
  });

  it("Starts includes the nudge, and the play row says which keys nudge", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r1: { ...cam1Sync, offset_s: -64.68, nudge_s: 0.1 } } }));
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("grid", { name: "Recordings" });
    expect(within(rowOf("Cam 1")).getByText(/1:04\.6 before the master/)).toBeInTheDocument();
    expect(within(rowOf("Cam 1")).queryByText(/nudged/)).toBeNull();
    expect(await within(inspector()).findByText("⌥← ⌥→ nudge")).toHaveAttribute("title", expect.stringMatching(/Drag the camera's line.*⌥← ⌥→ one frame.*10 ms/));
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
    const master = await screen.findByRole("slider", { name: "Master time" });
    master.focus();
    await userEvent.keyboard("{PageUp}{PageUp}");
    const camera = within(inspector()).getByRole("slider", { name: "Camera time" });
    camera.focus();
    await userEvent.keyboard("{ArrowRight}");
    await openDetails();
    expect(screen.getByText("0:10:00.000 – 0:10:04.000 (master)")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "These line up" }));
    await waitFor(() => expect(within(rowOf("Cam 3")).getByText("Set by hand")).toBeInTheDocument());
    expect(screen.getByText("0:10:00.000 – 0:10:04.000 (master)")).toBeInTheDocument();
  });

  it("Space on Try again or Continue keeps its own meaning", async () => {
    a.getEnvelope.mockRejectedValue(new ApiError(422, "envelope_failed", "boom"));
    renderScreen("/p/p1/sync?rec=r1");
    const retry = await within(await screen.findByRole("region", { name: /inspector/i })).findByRole("button", { name: "Try again" });
    retry.focus();
    await userEvent.keyboard(" ");
    expect(screen.getByRole("button", { name: "Play" })).toHaveAttribute("aria-pressed", "false");
    expect(player.prime).not.toHaveBeenCalled();
    screen.getByRole("button", { name: "Continue to Drops" }).focus();
    await userEvent.keyboard(" ");
    expect(screen.getByRole("button", { name: "Play" })).toHaveAttribute("aria-pressed", "false");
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
    expect(screen.getByRole("button", { name: "Play" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("radio", { name: "4 s" })).toHaveAttribute("aria-checked", "true");
  });
});

const warn = (short: string, detail: string, code: SyncReason["code"] = "low_agreement"): SyncReason => ({ code, short, detail, level: "warn" });
const info: SyncReason = { code: "placed_by_clock", short: "Placed by camera clock", detail: "Placed 12.0 s from Cam 2's other recordings.", level: "info" };

describe("Sync review: reasons", () => {
  const withReasons = (reasons: SyncReason[]) =>
    set012({ sync: { r1: cam1Sync, r2: { ...cam2Sync, reasons }, r3: sync("manual_required", 0) } });

  it("shows only the first warn reason's short in the table row's Check, with no engine detail", async () => {
    a.getProject.mockResolvedValue(withReasons([info, warn("Weak match", "Only 3 of 9 windows agree."), warn("Overlaps Cam 2 clip", "x", "overlaps_recording")]));
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    const row = rowOf("Cam 2");
    const line = within(row).getByText("Weak match");
    expect(line).not.toHaveAttribute("title");
    expect(row.innerHTML).not.toContain("Only 3 of 9 windows agree.");
    expect(within(row).queryByText("Overlaps Cam 2 clip")).toBeNull();
    expect(within(row).queryByText("Placed by camera clock")).toBeNull();
    // rows that are fine stay quiet
    expect(within(rowOf("Cam 1")).queryByText("Weak match")).toBeNull();
  });

  it("lists every reason in the inspector; Why? reveals the detail", async () => {
    a.getProject.mockResolvedValue(withReasons([warn("Weak match", "Only 3 of 9 windows agree."), warn("Overlaps Cam 2 clip", "Overlaps GX010025 by 4 s.", "overlaps_recording")]));
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("grid", { name: "Recordings" });
    const insp = within(inspector());
    await openDetails();
    expect(insp.getByText("Weak match", { selector: ".reason-short" })).toBeVisible();
    expect(insp.getByText("Overlaps Cam 2 clip")).toBeVisible();
    expect(insp.queryByText("Only 3 of 9 windows agree.")).not.toBeVisible();
    await userEvent.click(insp.getAllByText("Why?")[0]);
    expect(insp.getByText("Only 3 of 9 windows agree.")).toBeVisible();
    // the numbers are there too: on the badge, and for screen readers
    expect(insp.getByText(/48% sure/)).toBeInTheDocument();
    expect(insp.getByLabelText("The numbers")).toHaveTextContent("How sure48%");
  });

  it("shows an info reason as a quiet note, not a warning", async () => {
    a.getProject.mockResolvedValue(withReasons([info]));
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("grid", { name: "Recordings" });
    await openDetails();
    // a note is no warning: it isn't listed as one, it's kept with the numbers (screen readers, the footer's tooltip)
    expect(within(inspector()).queryByRole("list", { name: "Why this needs a look" })).toBeNull();
    const note = within(inspector()).getByText("Placed by camera clock");
    expect(note.closest("dl")).toHaveAccessibleName("The numbers");
    expect(inspector().querySelector(".sync-foot")?.getAttribute("title")).toContain("Placed by camera clock");
    // the table row has no warning line for an info-only result
    expect(within(rowOf("Cam 2")).queryByText("Placed by camera clock")).toBeNull();
  });

  it("tells same-named files in different cameras apart by camera, and in one camera by folder", async () => {
    a.getProject.mockResolvedValue(
      project({
        cameras: [
          cam("Cam 1", [rec("a", { files: ["/x/Card A/GX010024.MP4"] }), rec("b", { files: ["/x/Card B/GX010024.MP4"] })], "c1"),
          cam("Cam 2", [rec("c", { files: ["/x/Cam 2/GX010024.MP4"] })], "c2"),
        ],
        sync: { a: sync("ok"), b: sync("ok"), c: sync("ok") },
      }),
    );
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    const text = rows().map((r) => r.textContent);
    expect(text.filter((t) => t?.includes("Card A")).length).toBe(1);
    expect(text.filter((t) => t?.includes("Card B")).length).toBe(1);
    expect(text.filter((t) => t?.includes("Cam 2") && t.includes("GX010024") && !t.includes("Card")).length).toBe(1);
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
    await screen.findByRole("grid", { name: "Recordings" });
    await openDetails();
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

  it("a fine row stays quiet: no reason line, a quiet note when placed by clock", async () => {
    const p = set012();
    p.sync.r1 = { ...cam1Sync, reasons: [info, warn("Old doubt", "d")] };
    a.getProject.mockResolvedValue(p);
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    const row = rowOf("Cam 1");
    expect(within(row).queryByText("Old doubt")).toBeNull();
    expect(within(row).getByRole("img", { name: "Note: placed using camera clock" })).toBeInTheDocument();
  });

  it("says 'checked by you' in the inspector after a decision, with no warning styling", async () => {
    const p = set012();
    p.sync.r1 = { ...cam1Sync, decision_rev: 1, reasons: [warn("Weak match", "Only 3 of 9.")] };
    a.getProject.mockResolvedValue(p);
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("grid", { name: "Recordings" });
    await openDetails();
    const insp = within(inspector());
    expect(inspector().querySelector(".sync-foot")).toHaveTextContent(/checked by you$/);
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
    const input = await screen.findByLabelText(/offset/i, { selector: "input" });
    await userEvent.type(input, "b");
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
    expect(screen.getByRole("img", { name: /Master and Cam 1 beats, 4 s around/ })).toBeInTheDocument();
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

  it("the Beats view adds no how-to line", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await ready();
    await userEvent.keyboard("b");
    expect(screen.queryByText(/In sync when the line peaks/)).not.toBeInTheDocument();
    expect(screen.queryByText(/kick-drum/)).not.toBeInTheDocument();
    expect(screen.queryByText(/snare/)).not.toBeInTheDocument();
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

describe("Sync: the recordings list folds and remembers", () => {
  beforeEach(() => localStorage.removeItem("boothsync:layout:sync"));

  it("hides to a rail with the count, comes back, and is remembered on the next visit", async () => {
    const first = renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    await userEvent.click(screen.getByRole("button", { name: "Hide the recordings" }));
    expect(screen.queryByRole("grid", { name: "Recordings" })).toBeNull();
    const rail = screen.getByRole("button", { name: "Show the recordings" });
    expect(rail).toHaveAttribute("aria-expanded", "false");
    expect(rail).toHaveTextContent(/Recordings · \d+/);
    expect(screen.queryByRole("separator", { name: "Resize the recordings list" })).toBeNull();
    first.unmount();

    renderScreen();
    expect(await screen.findByRole("button", { name: "Show the recordings" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show the recordings" }));
    expect(await screen.findByRole("grid", { name: "Recordings" })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("boothsync:layout:sync")!)).toMatchObject({ collapsed: false });
  });

  it("keeps a dragged width, and a double-click on the divider puts it back", async () => {
    localStorage.setItem("boothsync:layout:sync", JSON.stringify({ paneW: 420, collapsed: false }));
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    const split = document.querySelector(".sync-split") as HTMLElement;
    expect(split.style.gridTemplateColumns).toMatch(/^420px auto/);
    fireEvent.doubleClick(screen.getByRole("separator", { name: "Resize the recordings list" }));
    expect(split.style.gridTemplateColumns).toBe("");
    expect(JSON.parse(localStorage.getItem("boothsync:layout:sync")!)).toMatchObject({ paneW: null });
  });

  it("works with storage switched off", async () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("off");
    });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("off");
    });
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    await userEvent.click(screen.getByRole("button", { name: "Hide the recordings" }));
    expect(screen.getByRole("button", { name: "Show the recordings" })).toBeInTheDocument();
    get.mockRestore();
    set.mockRestore();
  });
});

describe("Sync: tour", () => {
  beforeEach(() => localStorage.removeItem("boothsync:tour:sync"));

  it("opens on a first visit when the selected row needs a listen; Skip tour remembers it", async () => {
    renderScreen("/p/p1/sync?rec=r2");
    const card = await screen.findByRole("dialog", { name: "The list" });
    expect(card).toHaveTextContent("Step 1 of 3");
    expect(card).toHaveTextContent("What needs you is at the top.");
    await userEvent.click(within(card).getByRole("button", { name: "Skip tour" }));
    expect(screen.queryByRole("dialog", { name: "The list" })).not.toBeInTheDocument();
    expect(localStorage.getItem("boothsync:tour:sync")).not.toBeNull();
  });

  it("walks the list, Listen and Drag to nudge (Accept is the accent button: no step)", async () => {
    expect(SYNC_TOUR.map((s) => [s.target, s.title, s.body])).toEqual([
      [".sync-list", "The list", "What needs you is at the top."],
      [".sync-listen", "Listen", "Play: master in your left ear, camera in your right."],
      [".sync-nudge", "Drag to nudge", "Drag the camera's line, or ⌥← ⌥→, until it sounds like one."],
    ]);
    localStorage.setItem("boothsync:tour:sync", "1");
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("button", { name: "Play" });
    for (const step of SYNC_TOUR) expect(document.querySelector(step.target)).not.toBeNull();
  });

  it("does not open on its own while the selected row has nothing to listen to; it opens once one that needs a listen is selected", async () => {
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    // r3 needs lining up by hand: the tour's Listen, Nudge and Accept targets aren't there
    expect(rowOf("Cam 3")).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("dialog", { name: "The list" })).not.toBeInTheDocument();
    expect(localStorage.getItem("boothsync:tour:sync")).toBeNull();
    await userEvent.click(within(rowOf("Cam 2")).getByText("Cam 2"));
    expect(await screen.findByRole("dialog", { name: "The list" })).toBeInTheDocument();
  });

  it("Help → Show the Sync tour opens it any time, even on a row with nothing to listen to", async () => {
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    expect(screen.queryByRole("dialog", { name: "The list" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Help" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Show the Sync tour" }));
    expect(await screen.findByRole("dialog", { name: "The list" })).toBeInTheDocument();
  });

  it("Help → Show the Sync tour reopens it", async () => {
    localStorage.setItem("boothsync:tour:sync", "1");
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    expect(screen.queryByRole("dialog", { name: "The list" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Help" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Show the Sync tour" }));
    expect(await screen.findByRole("dialog", { name: "The list" })).toBeInTheDocument();
  });

  it("while it is open, ↓ and ⌘↵ do nothing", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { r1: cam1Sync, r2: cam2Sync, r3: { ...sync("manual", 1), offset_s: -7 } } }));
    renderScreen();
    await screen.findByRole("dialog", { name: "The list" });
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

  it("reads top to bottom: header, how-to, frame, Play, nudge keys, waveform, Accept, spots, the warning, one footer line", async () => {
    a.getProject.mockResolvedValue(weak());
    renderScreen("/p/p1/sync?rec=r2");
    const play = await screen.findByRole("button", { name: "Play" });
    const insp = within(inspector());
    const head = insp.getByRole("heading", { level: 2 });
    expect(head).toHaveTextContent(/^Cam 2 · /);
    const badge = insp.getByText("Needs a listen", { selector: ".badge" });
    expect(badge).toHaveTextContent("Needs a listen · 48% sure");
    // one short line; the how-to in full is its tooltip and for screen readers
    const how = insp.getByText("Listen, then accept.").closest("p")!;
    expect(how).toHaveTextContent(/^Weak match\. Listen, then accept\./);
    expect(how).toHaveAttribute("title", "Press Space to hear the master (left ear) and this camera (right ear). If they sound like one, accept.");
    expect(within(how).getByText(/Press Space to hear the master/)).toHaveClass("sr-only");
    const frame = insp.getByLabelText("Cam 2 frame");
    expect(insp.queryByText(/This camera starts/)).toBeNull(); // the list says how it sits
    expect(play).toHaveAttribute("aria-pressed", "false");
    expect(play).toHaveTextContent("Play");
    // no nudge buttons: the keys, said once, and a drag on the waveform
    expect(insp.queryByRole("group", { name: "Nudge" })).toBeNull();
    expect(insp.queryByRole("button", { name: /Move Cam 2/ })).toBeNull();
    const keys = insp.getByText("⌥← ⌥→ nudge");
    // nothing moved yet: no "moved" line
    expect(insp.queryByText("Not moved yet.")).toBeNull();
    // one readable time under the picture; the SMPTE timecode only on hover
    const cap = inspector().querySelector(".proxy-frame figcaption")!;
    expect(cap.textContent).toMatch(/^Master \d+:\d\d:\d\d\.\d$/);
    expect(cap.getAttribute("title")).toMatch(/^Master timecode \d\d:\d\d:\d\d[;:]\d\d$/);
    const wave = insp.getByRole("img", { name: /Master and Cam 2 beats/ });
    // the legend is the waveform's tooltip
    expect(wave.closest(".waveform")).toHaveAttribute("title", "Filled: the master · line: Cam 2 · drag the line to move it");
    expect(insp.queryByText("master (filled)")).toBeNull();
    const accept = insp.getByRole("button", { name: "Accept as synced" });
    expect(accept).toHaveClass("btn", "primary", "sync-accept");
    // Fine-tune and Details are no folds now
    expect(insp.queryByRole("button", { name: "Fine-tune" })).toBeNull();
    expect(insp.queryByRole("button", { name: "Details" })).toBeNull();
    const spots = insp.getByRole("heading", { name: "Spots" });
    const warning = insp.getByText("Weak match", { selector: ".reason-short" });
    expect(warning).toBeVisible();
    const foot = inspector().querySelector(".sync-foot")!;
    expect(foot).toHaveTextContent("1 of 1 spots agree");
    [head, badge, how, frame, play, keys, wave, accept, spots, warning, foot].reduce((x, y) => (before(x, y), y));
    onePrimary();
    // no numbers in the main view
    expect(mainText()).not.toMatch(/confidence|ppm|window|How sure|Why\?/i);
  });

  it("Play's name follows its label: Play, then Stop", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    const play = await screen.findByRole("button", { name: "Play" });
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
    await waitFor(() => expect(screen.getByRole("grid", { name: "Recordings" })).toHaveTextContent("1:04.6 before the master"));
    // the screen reader hears the same plain words, not a signed offset
    expect(inspector().querySelector("[aria-live]")).toHaveTextContent(/^Cam 1: Moved 1 frame later\.\u200b?$/);
  });

  it("Fine-tune shows the spots, the view and span and Loop; Reset my moves and Sync this recording again are in ⋯", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r1: { ...cam1Sync, nudge_s: FRAME } } }));
    a.resyncOne.mockResolvedValue(job("j9", { kind: "sync", target: "r1", status: "queued" }));
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("button", { name: "Play" });
    const insp = within(inspector());
    for (const n of ["Start", "Middle", "End", "Loop"]) expect(insp.getByRole("button", { name: n })).toBeVisible();
    for (const n of ["Reset my moves", "Line up by hand", "Sync this recording again…"]) expect(insp.queryByRole("button", { name: n })).toBeNull();
    expect(insp.getByRole("heading", { name: "Spots" })).toBeVisible();
    // the legend is a tooltip, not a line
    expect(insp.queryByText(/On the line/)).toBeNull();
    expect(insp.getByRole("heading", { name: "Spots" }).closest("[title]")).toHaveAttribute("title", "On the line: agrees · above or below: doesn't · faded: you've listened");
    expect(insp.getByRole("listbox", { name: "Check points" })).toBeVisible();
    expect(insp.getByRole("radiogroup", { name: "Show" })).toBeVisible();
    expect(insp.getByRole("radiogroup", { name: "Span" })).toBeVisible();
    expect(insp.getAllByRole("option")[1]).toHaveAccessibleName("Spot at 2:10, 4.0 ms above the line, listened");
    expect(insp.getAllByRole("option")[2]).toHaveAccessibleName(/doesn't agree$/);
    await userEvent.click(insp.getByRole("button", { name: "Recording actions" }));
    for (const n of ["Reset my moves", "Line up by hand", "Sync this recording again…"]) expect(screen.getByRole("menuitem", { name: n })).toBeEnabled();
    await userEvent.click(screen.getByRole("menuitem", { name: "Sync this recording again…" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Sync this recording again?");
    expect(dialog).toHaveTextContent("Your moves (1 frame later) will be replaced.");
    expect(dialog).not.toHaveTextContent(/nudge|ms\b| f\b/);
    await userEvent.click(within(dialog).getByRole("button", { name: "Sync again" }));
    expect(a.resyncOne).toHaveBeenCalledWith("p1", "r1");
  });

  it("Details is one footer line, every number in its tooltip and for screen readers; a warning stays in view", async () => {
    a.getProject.mockResolvedValue(weak());
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("button", { name: "Play" });
    const insp = within(inspector());
    const foot = inspector().querySelector(".sync-foot")!;
    expect(foot.textContent).toMatch(/1 of 1 spots agree$/);
    expect(foot.getAttribute("title")).toMatch(/How sure: 48%/);
    const list = insp.getByLabelText("The numbers");
    expect(list).toHaveTextContent("How sure48%");
    expect(list).toHaveTextContent("Spots checked1 of 1");
    expect(list).toHaveTextContent(/In numbersoffset −0:01:00\.720/);
    expect(insp.getByText("Weak match", { selector: ".reason-short" })).toBeVisible();
  });

  it("every shortcut works with focus anywhere in the inspector", async () => {
    a.nudge.mockImplementation(async (_p, _r, d) => ({ ...cam1Sync, nudge_s: d }));
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("button", { name: "Play" });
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
    expect(screen.getByLabelText("Offset (master time at recording start)")).toHaveFocus();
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
    await userEvent.click(await screen.findByRole("button", { name: "Accept as synced" }));
    expect(await within(inspector()).findByText("Accepted as synced.")).toBeInTheDocument();
    expect(screen.queryByText(/re-runs sync/)).toBeNull();
    expect(within(inspector()).queryByRole("button", { name: "Accept as synced" })).toBeNull();
    const next = within(inspector()).getByRole("button", { name: "Next to review: Cam 3 · GX010051 ›" });
    expect(next).toHaveClass("primary");
    onePrimary();
    await userEvent.click(within(inspector()).getByRole("button", { name: "Undo" }));
    expect(a.unacceptSync).toHaveBeenCalledWith("p1", "r2");
    expect(await within(inspector()).findByText("Back to Needs a listen.")).toBeInTheDocument();
    expect(within(inspector()).getByRole("button", { name: "Accept as synced" })).toHaveClass("primary");
    expect(within(inspector()).getByText("Moved 1 frame later.")).toBeInTheDocument();
    expect(within(rowOf("Cam 2")).getByText("Needs a listen")).toBeInTheDocument();
    expect(within(inspector()).queryByRole("button", { name: "Undo" })).toBeNull();
    onePrimary();
  });

  it("'Next to review' selects the next one that needs you", async () => {
    const accepted = { ...cam2Sync, status: "ok" as const, pre_accept: { status: "needs_review" as const, accepted_overlaps: [] } };
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r2: accepted } }));
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("button", { name: "Play" });
    expect(within(inspector()).getByText("Accepted as synced.")).toBeInTheDocument();
    await userEvent.click(within(inspector()).getByRole("button", { name: "Next to review: Cam 3 · GX010051 ›" }));
    expect(rowOf("Cam 3")).toHaveAttribute("aria-selected", "true");
    expect(within(inspector()).getByRole("heading", { level: 2 })).toHaveTextContent("Cam 3");
  });

  it("a short restart clip placed by the camera clock says so: no green Synced, no percent", async () => {
    const byClock = { ...sync("ok", 0.6), offset_s: 1800, reasons: [{ code: "placed_by_clock" as const, short: "Placed using camera clock", detail: "d", level: "info" as const }] };
    const p = set012({ sync: { r1: cam1Sync, r2: { ...cam2Sync, status: "ok" }, r3: byClock } });
    p.cameras[2].recordings[0].duration_s = 2.4;
    a.getProject.mockResolvedValue(p);
    renderScreen("/p/p1/sync?rec=r3");
    await screen.findByRole("grid", { name: "Recordings" });
    const badge = inspector().querySelector(".panel-head .badge")!;
    expect(badge).toHaveTextContent("Short clip · placed by camera clock");
    expect(badge).toHaveClass("offline");
    expect(badge).not.toHaveClass("ok");
    expect(inspector().querySelector(".panel-head")).not.toHaveTextContent(/% sure|Synced/);
    // its card: a neutral dot, read as placed by the clock
    expect(rowOf("Cam 3").querySelector(".dot")).toHaveClass("offline");
    expect(within(rowOf("Cam 3")).getByText(/Placed by camera clock/)).toHaveClass("sr-only");
    // it still counts as synced: nothing here needs you
    expect(strip()).not.toHaveTextContent(/need/);
  });

  it("with nothing left: the strip's Continue to Drops is the one way on, with no copy in the inspector", async () => {
    const accepted = { ...cam2Sync, status: "ok" as const, pre_accept: { status: "needs_review" as const, accepted_overlaps: [] } };
    a.getProject.mockResolvedValue(set012({ sync: { r1: cam1Sync, r2: accepted, r3: { ...sync("manual", 1), offset_s: -7 } } }));
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("button", { name: "Play" });
    expect(within(inspector()).queryByRole("button", { name: /Continue to Drops/ })).toBeNull();
    expect(within(inspector()).queryByRole("button", { name: /Next to review/ })).toBeNull();
    onePrimary();
    const btn = within(strip()).getByRole("button", { name: "Continue to Drops" });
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
    await screen.findByRole("button", { name: "Play" });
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
    await screen.findByRole("button", { name: "Play" });
    await userEvent.click(within(inspector()).getByRole("button", { name: "Undo" }));
    expect(await within(inspector()).findByText("Couldn't undo the accept. Try again.")).toBeInTheDocument();
    expect(inspector().textContent).not.toMatch(/Traceback|KeyError/);
  });

  it("any synced row points to the next one that needs you, without the Accepted notice", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("button", { name: "Play" });
    // the next one down the list (camera order), wrapping round
    expect(within(inspector()).getByRole("button", { name: /^Next to review: Cam 2 · GX010044/ })).toHaveClass("primary");
    expect(within(inspector()).queryByText("Accepted as synced.")).toBeNull();
    expect(within(inspector()).queryByRole("button", { name: "Undo" })).toBeNull();
    onePrimary();
  });

  it("while recordings are syncing, a synced row says why instead of offering Continue", async () => {
    a.getProject.mockResolvedValue(allChecked());
    a.projectJobs.mockResolvedValue([job("j1", { kind: "sync", target: "r3", status: "running", progress: 0.4 })]);
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("button", { name: "Play" });
    expect(await within(inspector()).findByText("Waiting for sync")).toBeInTheDocument();
    expect(within(inspector()).queryByRole("button", { name: /Continue to Drops/ })).toBeNull();
  });

  it("behind the soft gate (a recording out of reach), a synced row offers no Continue of its own", async () => {
    const p = allChecked();
    p.cameras.push(cam("Cam 4", [rec("r4", { offline: true })], "c4"));
    a.getProject.mockResolvedValue(p);
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("button", { name: "Play" });
    expect(strip()).toHaveTextContent("1 recording can't sync");
    expect(within(inspector()).queryByRole("button", { name: /Continue to Drops/ })).toBeNull();
    expect(within(inspector()).queryByRole("button", { name: /Next to review/ })).toBeNull();
  });

  it("the waveform's name is plain: no signed offset", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("button", { name: "Play" });
    expect(within(inspector()).getByRole("img", { name: "Master and Cam 1 beats, 4 s around the selected spot" })).toBeInTheDocument();
  });

  it("the shortcut list uses the screen's words, with the same keys", () => {
    expect(SYNC_SHORTCUTS.map((s) => [s.keys, s.action])).toEqual([
      ["↑ ↓", "Previous or next recording"],
      ["⇧N", "Next recording needing attention"],
      ["[ ]", "Previous or next spot"],
      ["⇧[ ⇧]", "First or last spot"],
      ["⌥[ ⌥]", "Previous or next spot that disagrees"],
      ["Z ⇧Z", "Span: 4 s, 1 s, ¼ s"],
      ["B", "Beats or waveform view"],
      ["Space", "Play or stop"],
      ["⌥← ⌥→", "Move the camera 1 frame earlier or later"],
      ["⌥⇧← ⌥⇧→", "Move it a little earlier or later"],
      ["⌥0", "Reset my moves"],
      ["⇧↵", "Accept as synced (in the panel)"],
      ["M", "Line up by hand"],
      ["⌘↵", "Continue to Drops"],
    ]);
  });

  it("a move after the accept hides Undo at once (the accept is no longer the last decision)", async () => {
    const accepted = { ...cam2Sync, status: "ok" as const, pre_accept: { status: "needs_review" as const, accepted_overlaps: [] } };
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r2: accepted } }));
    a.nudge.mockImplementation(() => new Promise(() => {}));
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("button", { name: "Play" });
    expect(within(inspector()).getByRole("button", { name: "Undo" })).toBeInTheDocument();
    await nudgeKey();
    expect(within(inspector()).queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("no Undo without pre_accept", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r2: { ...cam2Sync, status: "ok", pre_accept: null } } }));
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("button", { name: "Play" });
    expect(within(inspector()).queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("a failed sync: badge, a plain line, Try again and Details with the engine's words", async () => {
    a.projectJobs.mockResolvedValue([job("j1", { kind: "sync", target: "r1", status: "failed", error: "Traceback\nRuntimeError: moov atom not found" })]);
    a.resyncOne.mockResolvedValue(job("j2", { kind: "sync", target: "r1", status: "queued" }));
    renderScreen("/p/p1/sync?rec=r1");
    const insp = within(await screen.findByRole("region", { name: /inspector/i }));
    expect(await insp.findByText("Sync failed", { selector: ".badge" })).toBeInTheDocument();
    expect(insp.getByText(/^Couldn't sync Cam \d\.$/)).toBeInTheDocument();
    // why, what to do and the engine's words wait under Details
    expect(insp.getByText(/^The file looks cut short/)).not.toBeVisible();
    expect(insp.getByText(/RuntimeError: moov atom not found/)).not.toBeVisible();
    expect(insp.getByRole("button", { name: "Try again" })).toHaveClass("primary");
    onePrimary();
    await userEvent.click(insp.getByRole("button", { name: "Try again" }));
    expect(a.resyncOne).toHaveBeenCalledWith("p1", "r1");
  });

  it("jump and segmented buttons are at least --hit-min tall", () => {
    const appCss = read("../styles/app.css");
    expect(appCss).toMatch(/\.jump \.btn[^{]*\{[^}]*min-height: var\(--hit-min\)/);
    expect(appCss).toMatch(/\.segmented \.btn[^{]*\{[^}]*min-height: var\(--hit-min\)/);
  });
});
