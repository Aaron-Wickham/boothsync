import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { EngineEvent, Project, SyncReason, SyncResult, SyncWindow } from "../api/types";
import { resetWaveMode } from "../lib/waveMode";
import { toRecording } from "../lib/syncMap";
import { SYNC_TOUR } from "./syncTour";
import { cam, job, project, rec, sync } from "../test/fixtures";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      getProject: vi.fn(), projectJobs: vi.fn(), cancelJob: vi.fn(), retryJob: vi.fn(), health: vi.fn(),
      waveform: vi.fn(), getEnvelope: vi.fn(), nudge: vi.fn(), setManualOffset: vi.fn(), acceptSync: vi.fn(), resync: vi.fn(), resyncOne: vi.fn(),
    },
    subscribe: vi.fn(),
  };
});

const player = vi.hoisted(() => ({
  prime: vi.fn(),
  start: vi.fn(async () => {}),
  stop: vi.fn(),
  position: vi.fn(() => null),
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
  localStorage.setItem("setcut:tour:sync", "1");
});
afterEach(() => {
  document.title = "";
});

const grid = () => screen.getByRole("grid", { name: "Recordings" });
const rows = () => within(grid()).getAllByRole("row").slice(1);
const inspector = () => screen.getByRole("region", { name: /inspector/i });
const strip = () => screen.getByRole("region", { name: "Next step" });
const onePrimary = () => expect(document.querySelectorAll(".btn.primary")).toHaveLength(1);
const allChecked = () => set012({ sync: { r1: cam1Sync, r2: { ...cam2Sync, status: "ok" }, r3: { ...sync("manual", 1), offset_s: -7 } } });

describe("Sync review: table", () => {
  it("sorts attention first and selects the first attention row", async () => {
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    const r = rows();
    expect(within(r[0]).getByText("Cam 3")).toBeInTheDocument();
    expect(within(r[0]).getByText("Line up by hand")).toBeInTheDocument();
    expect(within(r[1]).getByText("Cam 2")).toBeInTheDocument();
    expect(within(r[1]).getByText("Needs a listen")).toBeInTheDocument();
    expect(within(r[2]).getByText("Cam 1")).toBeInTheDocument();
    expect(r[0]).toHaveAttribute("aria-selected", "true");
  });

  it("has the columns Camera · Recording · Status · Starts · Check, in plain words", async () => {
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    expect(within(grid()).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Camera", "Recording", "Status", "Starts", "Check"]);
    const r2 = rows()[1];
    expect(within(r2).getByText("1:00.7 before the master")).toBeInTheDocument();
    expect(within(r2).getByText(/GX010044 \+1/)).toBeInTheDocument();
    expect(within(rows()[2]).getByText("1:04.7 before the master")).toBeInTheDocument();
    expect(within(rows()[2]).getByText("Sounds right")).toBeInTheDocument();
    // no ppm, drift, confidence or windows in the list
    expect(grid().textContent).not.toMatch(/ppm|%|windows/);
    // needs offset: no start yet
    expect(within(rows()[0]).getAllByText("—")).toHaveLength(1);
  });

  it("Starts reads 'With the master' at 0 and Check reads 'Lined up by you' for a hand-set offset", async () => {
    a.getProject.mockResolvedValue(
      project({
        cameras: [cam("Cam 1", [rec("r1")], "c1"), cam("Cam 2", [rec("r2")], "c2")],
        sync: { r1: fitted({ offset_s: 0 }), r2: { ...sync("manual", 1), offset_s: 7.25 } },
      }),
    );
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    expect(within(rows()[0]).getByText("7.3 s after the master")).toBeInTheDocument();
    expect(within(rows()[0]).getByText("Lined up by you")).toBeInTheDocument();
    expect(within(rows()[1]).getByText("With the master")).toBeInTheDocument();
  });

  it("a camera with no sound says so in Check", async () => {
    const p = set012();
    p.cameras[2].recordings[0].media = p.cameras[2].recordings[0].media.map((m) => ({ ...m, has_audio: false }));
    a.getProject.mockResolvedValue(p);
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    expect(within(rows()[0]).getByText("No sound on this camera")).toBeInTheDocument();
  });

  it("?rec= preselects a recording", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("grid", { name: "Recordings" });
    expect(rows()[2]).toHaveAttribute("aria-selected", "true");
    expect(within(inspector()).getByRole("heading", { name: /Cam 1/ })).toBeInTheDocument();
  });

  it("↓ and ⇧N move the selection without re-sorting", async () => {
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    await userEvent.keyboard("{ArrowDown}");
    expect(rows()[1]).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{ArrowDown}");
    expect(rows()[2]).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("N"); // Caps Lock N, no Shift: nothing
    expect(rows()[2]).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{Shift>}N{/Shift}");
    expect(rows()[0]).toHaveAttribute("aria-selected", "true");
  });

  it("shows a running sync with a progress bar", async () => {
    a.projectJobs.mockResolvedValue([job("j1", { kind: "sync", target: "r1", status: "running", progress: 0.4 })]);
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    expect(within(rows()[2]).getByText("Syncing…")).toBeInTheDocument();
    expect(within(rows()[2]).getByRole("progressbar")).toBeInTheDocument();
  });

  it("invites the user to Import when there are no recordings", async () => {
    a.getProject.mockResolvedValue(project());
    renderScreen();
    expect(await screen.findByText(/Nothing to review yet\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Add footage on Import" })).toHaveAttribute("href", "/p/p1/import");
  });

  it("asks for the master when it is unset, and Continue goes through the soft gate", async () => {
    a.getProject.mockResolvedValue(set012({ master_audio: null }));
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    expect(strip()).toHaveTextContent("Set the master audio first.");
    expect(strip()).toHaveTextContent("Every camera syncs to it.");
    expect(within(strip()).getByRole("link", { name: "Go to Import" })).toHaveAttribute("href", "/p/p1/import");
    expect(screen.getByRole("button", { name: "Sync all again…" })).toBeDisabled();
    const cont = within(strip()).getByRole("button", { name: "Continue to Drops" });
    expect(cont).toBeEnabled();
    await userEvent.click(cont);
    expect(screen.getByRole("dialog")).toHaveTextContent("still need review");
  });
});

describe("Sync review: inspector", () => {
  it("defaults the check point to the lowest-scoring inlier and moves with ] and [", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    const list = await screen.findByRole("listbox", { name: "Check points" });
    const opts = within(list).getAllByRole("option");
    expect(opts).toHaveLength(4);
    expect(opts[1]).toHaveAttribute("aria-selected", "true");
    expect(opts[1]).toHaveAccessibleName("Window at 2:10, residual +4.0 ms, checked");
    expect(opts[2]).toHaveAccessibleName(/outlier$/);
    await userEvent.keyboard("]");
    expect(within(list).getAllByRole("option")[2]).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("[[[["); // "[[" types one "["
    expect(within(list).getAllByRole("option")[0]).toHaveAttribute("aria-selected", "true");
  });

  it("fetches master peaks in master time and camera peaks in recording time", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("listbox", { name: "Check points" });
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

  it("says when the waveform can't load and retries", async () => {
    a.waveform.mockRejectedValue(new ApiError(422, "waveform_failed", "boom"));
    renderScreen("/p/p1/sync?rec=r1");
    expect(await screen.findByText("Couldn't load the waveform.")).toBeInTheDocument();
    a.waveform.mockResolvedValue({ peaks: [0, 0] });
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByText("Couldn't load the waveform.")).not.toBeInTheDocument());
  });

  it("pressing +1 frame at 29.97 fps nudges by 1001/30000 s, optimistically", async () => {
    let resolve!: (r: SyncResult) => void;
    a.nudge.mockImplementation(() => new Promise((r) => (resolve = r)));
    renderScreen("/p/p1/sync?rec=r1");
    const btn = await screen.findByRole("button", { name: "Nudge Cam 1 forward 1 frame" });
    await userEvent.click(btn);
    expect(a.nudge).toHaveBeenCalledWith("p1", "r1", FRAME);
    expect(within(inspector()).getByText("-0:01:04.647")).toBeInTheDocument();
    expect(within(inspector()).getByText("+1 f nudge (+33.4 ms)")).toBeInTheDocument();
    await act(async () => resolve({ ...cam1Sync, nudge_s: FRAME }));
  });

  it("queues nudges strictly one at a time", async () => {
    const resolvers: ((r: SyncResult) => void)[] = [];
    a.nudge.mockImplementation(() => new Promise((r) => resolvers.push(r)));
    renderScreen("/p/p1/sync?rec=r1");
    const plus = await screen.findByRole("button", { name: "Nudge Cam 1 forward 10 ms" });
    await userEvent.click(plus);
    await userEvent.click(plus);
    expect(a.nudge).toHaveBeenCalledTimes(1);
    await act(async () => resolvers[0]({ ...cam1Sync, nudge_s: 0.01 }));
    await waitFor(() => expect(a.nudge).toHaveBeenCalledTimes(2));
    expect(a.nudge.mock.calls[1]).toEqual(["p1", "r1", 0.01]);
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r1: { ...cam1Sync, nudge_s: 0.02 } } }));
    await act(async () => resolvers[1]({ ...cam1Sync, nudge_s: 0.02 }));
    expect(await within(inspector()).findByText("+0.6 f nudge (+20.0 ms)")).toBeInTheDocument();
  });

  it("rolls back and offers Retry when a nudge fails", async () => {
    a.nudge.mockRejectedValueOnce(new ApiError(500, "boom", "disk full"));
    renderScreen("/p/p1/sync?rec=r1");
    await userEvent.click(await screen.findByRole("button", { name: "Nudge Cam 1 forward 1 frame" }));
    expect(await screen.findByText("Nudge didn't save. disk full")).toBeInTheDocument();
    expect(within(inspector()).getByText("-0:01:04.680")).toBeInTheDocument();
    a.nudge.mockResolvedValue({ ...cam1Sync, nudge_s: FRAME });
    await userEvent.click(within(inspector()).getByRole("button", { name: "Retry" }));
    expect(a.nudge).toHaveBeenLastCalledWith("p1", "r1", FRAME);
    await waitFor(() => expect(screen.queryByText("Nudge didn't save. disk full")).not.toBeInTheDocument());
  });

  it("⌥→ nudges one frame and Reset nudge undoes the whole nudge", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r1: { ...cam1Sync, nudge_s: 2 * FRAME } } }));
    a.nudge.mockImplementation(async (_p, _r, d) => {
      const next = { ...cam1Sync, nudge_s: 2 * FRAME + d };
      a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r1: next } }));
      return next;
    });
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("listbox", { name: "Check points" });
    await userEvent.keyboard("{Alt>}{ArrowRight}{/Alt}");
    expect(a.nudge).toHaveBeenCalledWith("p1", "r1", FRAME);
    expect(await within(inspector()).findByText("+3 f nudge (+100.1 ms)")).toBeInTheDocument();
    await userEvent.click(within(inspector()).getByRole("button", { name: "Reset nudge" }));
    await waitFor(() => expect(a.nudge).toHaveBeenCalledTimes(2));
    expect(a.nudge.mock.calls[1][2]).toBeCloseTo(-3 * FRAME, 9);
  });

  it("⌥→ still nudges after clicking a Time span option (the toggle doesn't swallow it)", async () => {
    a.nudge.mockResolvedValue({ ...cam1Sync, nudge_s: FRAME });
    renderScreen("/p/p1/sync?rec=r1");
    const zoom = await screen.findByRole("radiogroup", { name: "Time span" });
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
    await screen.findByRole("listbox", { name: "Check points" });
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
    await waitFor(() => expect(within(rows()[1]).getByText("Synced")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Accept as synced" })).not.toBeInTheDocument();
  });

  it("audition toggles with Space and plays both clips cut by the engine", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    const btn = await screen.findByRole("button", { name: "Audition" });
    expect(screen.getByText("L master · R Cam 1")).toBeInTheDocument();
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

  it("Space after clicking a nudge button auditions, it does not nudge again", async () => {
    a.nudge.mockImplementation(async (_p, _r, d) => ({ ...cam1Sync, nudge_s: d }));
    renderScreen("/p/p1/sync?rec=r1");
    await userEvent.click(await screen.findByRole("button", { name: "Nudge Cam 1 forward 1 frame" }));
    await userEvent.keyboard(" ");
    expect(a.nudge).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Audition" })).toHaveAttribute("aria-pressed", "true");
  });

  it("Space with focus on the check points auditions", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    const list = await screen.findByRole("listbox", { name: "Check points" });
    await userEvent.click(within(list).getAllByRole("option")[0]);
    await userEvent.keyboard(" ");
    expect(screen.getByRole("button", { name: "Audition" })).toHaveAttribute("aria-pressed", "true");
  });

  it("legend says master only when there is no camera clip", async () => {
    a.getProject.mockResolvedValue(
      set012({ cameras: [cam("Cam 1", [rec("r1", { files: ["/Volumes/T7/012/GX010021.MP4"], duration_s: 1491, proxy_path: null })], "c1")], sync: { r1: cam1Sync } }),
    );
    renderScreen("/p/p1/sync?rec=r1");
    expect(await screen.findByText("Master only, both ears")).toBeInTheDocument();
    expect(screen.queryByText("L master · R Cam 1")).not.toBeInTheDocument();
  });

  it("disables audition with the reason when the master is offline", async () => {
    a.getProject.mockResolvedValue(set012({ master_offline: true }));
    renderScreen("/p/p1/sync?rec=r1");
    expect(await screen.findByRole("button", { name: "Audition" })).toBeDisabled();
    expect(within(inspector()).getByText("Master audio is offline")).toBeInTheDocument();
  });
});

describe("Sync review: manual offset", () => {
  it("is open for a recording that needs an offset and validates on blur", async () => {
    a.setManualOffset.mockImplementation(async () => {
      a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r3: { ...sync("manual", 1), offset_s: -7.25 } } }));
      return { ...sync("manual", 1), offset_s: -7.25 };
    });
    renderScreen();
    const input = await screen.findByLabelText("Offset (master time at recording start)");
    expect(within(inspector()).getByText("No audio in this recording. Set where it starts on the master.")).toBeInTheDocument();
    await userEvent.type(input, "7.25.1");
    await userEvent.tab();
    expect(screen.getByText("Use H:MM:SS.mmm, e.g. -0:00:07.250")).toBeInTheDocument();
    expect(input).toHaveAccessibleDescription(/Use H:MM:SS.mmm/);
    await userEvent.clear(input);
    await userEvent.type(input, "-0:00:07.250");
    await userEvent.click(screen.getByRole("button", { name: "Set offset" }));
    expect(a.setManualOffset).toHaveBeenCalledWith("p1", "r3", -7.25);
    await waitFor(() => expect(within(rows()[0]).getByText("Set by hand")).toBeInTheDocument());
  });

  it("computes the offset from two marks", async () => {
    a.setManualOffset.mockResolvedValue({ ...sync("manual", 1), offset_s: -7.25 });
    renderScreen();
    const master = await screen.findByLabelText("Master time");
    await userEvent.clear(master);
    await userEvent.type(master, "0:18:42.300{Enter}");
    await userEvent.click(screen.getByRole("button", { name: "Mark master" }));
    const camera = screen.getByLabelText("Camera time");
    await userEvent.clear(camera);
    await userEvent.type(camera, "0:18:49.550{Enter}");
    await userEvent.click(screen.getByRole("button", { name: "Mark camera" }));
    expect(screen.getByText("-0:00:07.250", { selector: ".marks .mono" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Use this offset" }));
    await userEvent.click(screen.getByRole("button", { name: "Set offset" }));
    expect(a.setManualOffset).toHaveBeenCalledWith("p1", "r3", expect.closeTo(-7.25, 6));
  });

  it("is behind a disclosure for other statuses and M opens it", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    const toggle = await screen.findByRole("button", { name: /Set offset by hand/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByLabelText("Offset (master time at recording start)")).not.toBeInTheDocument();
    await userEvent.keyboard("m");
    expect(screen.getByLabelText("Offset (master time at recording start)")).toHaveFocus();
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
    expect(strip()).toHaveTextContent("1 recording needs lining up by hand, 1 needs a listen.");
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
    expect(strip()).toHaveTextContent("2 recordings need a listen.");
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
    expect(strip()).toHaveTextContent("1 recording needs a listen.");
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
    expect(strip()).toHaveTextContent("1 recording needs a listen, 1 couldn't sync.");
    expect(strip()).toHaveTextContent("Play each one and accept it if it sounds right. For the ones that couldn't sync, press Try again.");
    expect(within(strip()).getByRole("button", { name: "Continue to Drops" })).toBeEnabled();
  });

  it("a never-synced recording that is offline does not block: it goes through the soft gate", async () => {
    const p = set012({ sync: { r1: cam1Sync, r2: { ...cam2Sync, status: "ok" } } });
    p.cameras[2].recordings[0].offline = true;
    a.getProject.mockResolvedValue(p);
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    expect(strip()).toHaveTextContent("1 recording can't sync.");
    const cont = within(strip()).getByRole("button", { name: "Continue to Drops" });
    expect(cont).toBeEnabled();
    expect(cont).not.toHaveClass("primary");
    await userEvent.click(cont);
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Cam 3");
    await userEvent.click(within(dialog).getByRole("button", { name: "Continue anyway" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/timeline?step=drops");
  });

  it("when all are checked, Continue to Drops is the one primary and goes to Drops", async () => {
    a.getProject.mockResolvedValue(allChecked());
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    expect(strip()).toHaveTextContent("All checked: continue to Drops.");
    expect(strip()).toHaveTextContent("Every camera lines up with the master. Next, check where the drops land.");
    onePrimary();
    const cont = within(strip()).getByRole("button", { name: "Continue to Drops" });
    expect(cont).toHaveClass("primary");
    await userEvent.click(cont);
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/timeline?step=drops");
  });

  it("re-run asks first when nudges or set-by-hand offsets exist", async () => {
    a.getProject.mockResolvedValue(
      set012({ sync: { r1: { ...cam1Sync, nudge_s: FRAME }, r2: cam2Sync, r3: { ...sync("manual", 1), offset_s: -7 } } }),
    );
    a.resync.mockResolvedValue([job("j1", { kind: "sync", target: "r1", status: "queued" })]);
    renderScreen();
    await userEvent.click(await screen.findByRole("button", { name: "Sync all again…" }));
    const dialog = screen.getByRole("dialog", { name: "Sync all again?" });
    expect(dialog).toHaveTextContent("Sync 2 recordings again? 1 nudge will be replaced. 1 offset set by hand is kept.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Sync all again" }));
    expect(a.resync).toHaveBeenCalledWith("p1");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("re-runs straight away when nothing would be replaced", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { r1: cam1Sync, r2: cam2Sync, r3: sync("manual_required", 0) } }));
    a.resync.mockResolvedValue([]);
    renderScreen();
    await userEvent.click(await screen.findByRole("button", { name: "Sync all again…" }));
    expect(a.resync).toHaveBeenCalledWith("p1");
  });

  it("re-sorts only when the re-run finishes", async () => {
    a.resync.mockResolvedValue([job("j1", { kind: "sync", target: "r1", status: "queued" })]);
    a.getProject.mockResolvedValue(set012({ sync: { r1: cam1Sync, r2: cam2Sync, r3: sync("manual_required", 0) } }));
    renderScreen();
    await userEvent.click(await screen.findByRole("button", { name: "Sync all again…" }));
    // r1 now needs review: it must not jump while the job runs
    a.getProject.mockResolvedValue(set012({ sync: { r1: { ...cam1Sync, status: "needs_review", confidence: 0.3 }, r2: cam2Sync, r3: sync("manual_required", 0) } }));
    await act(async () => emit({ type: "job", job: job("j1", { kind: "sync", target: "r1", status: "running" }) }));
    expect(within(rows()[2]).getByText("Cam 1")).toBeInTheDocument();
    a.projectJobs.mockResolvedValue([job("j1", { kind: "sync", target: "r1", status: "done", progress: 1 })]);
    await act(async () => emit({ type: "job", job: job("j1", { kind: "sync", target: "r1", status: "done", progress: 1 }) }));
    await waitFor(() => expect(within(rows()[1]).getByText("Cam 1")).toBeInTheDocument());
  });

  it("Continue is a soft gate listing what still needs review", async () => {
    renderScreen();
    await userEvent.click(await screen.findByRole("button", { name: "Continue to Drops" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("2 recordings still need review: Cam 3 GX010051, Cam 2 GX010044. Continue anyway?");
    expect(within(dialog).getByRole("button", { name: "Review them" })).toHaveFocus();
    await userEvent.click(within(dialog).getByRole("button", { name: "Continue anyway" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/timeline?step=drops");
  });

  it("⌘↵ opens the same soft gate while recordings need you; Review them goes to the first one", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("grid", { name: "Recordings" });
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    const dialog = screen.getByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Review them" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/sync");
    expect(rows()[0]).toHaveAttribute("aria-selected", "true");
  });

  it("Continue goes straight on when everything is synced", async () => {
    a.getProject.mockResolvedValue(allChecked());
    renderScreen();
    expect(await screen.findByText("All checked: continue to Drops.")).toBeInTheDocument();
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/timeline?step=drops");
  });
});

describe("Sync review: review fixes", () => {
  it("jumps to first, middle, last and outliers by key and by button, and dims visited points", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    const list = await screen.findByRole("listbox", { name: "Check points" });
    const sel = () => within(list).getAllByRole("option").findIndex((o) => o.getAttribute("aria-selected") === "true");
    await userEvent.keyboard("{Shift>}]{/Shift}");
    expect(sel()).toBe(3);
    expect(within(list).getAllByRole("option")[1]).toHaveAccessibleName(/, checked$/);
    expect(within(list).getAllByRole("option")[0]).not.toHaveAccessibleName(/checked/);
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
    expect(screen.queryByRole("listbox", { name: "Check points" })).not.toBeInTheDocument();
    a.getProject.mockResolvedValue(set012());
    await act(async () => emit({ type: "project_changed", project_id: "p1" }));
    const list = await screen.findByRole("listbox", { name: "Check points" });
    expect(within(list).getAllByRole("option")[1]).toHaveAttribute("aria-selected", "true");
  });

  it("shows why a row needs review in the inspector", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    expect(await within(await screen.findByRole("region", { name: /inspector/i })).findByText("97% confidence · −17.8 ppm · −0.8 f drift · 3/4 windows")).toBeInTheDocument();
  });

  it("⇧↵ accepts only with focus in the inspector, then offers Undo", async () => {
    a.acceptSync.mockImplementation(async () => {
      a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r2: { ...cam2Sync, status: "ok" } } }));
      return { ...cam2Sync, status: "ok" };
    });
    a.resyncOne.mockResolvedValue(job("j9", { kind: "sync", target: "r2", status: "queued" }));
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("button", { name: "Accept as synced" });
    rows()[1].focus();
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(a.acceptSync).not.toHaveBeenCalled();
    screen.getByRole("button", { name: "Accept as synced" }).focus();
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(a.acceptSync).toHaveBeenCalledWith("p1", "r2");
    expect(await screen.findByText("Accepted as synced.")).toBeInTheDocument();
    expect(screen.getByText("Undo re-runs sync for this recording")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(a.resyncOne).toHaveBeenCalledWith("p1", "r2");
  });

  it("Accept waits for queued nudges", async () => {
    a.nudge.mockImplementation(() => new Promise(() => {}));
    renderScreen("/p/p1/sync?rec=r2");
    await userEvent.click(await screen.findByRole("button", { name: "Nudge Cam 2 forward 1 frame" }));
    expect(screen.getByRole("button", { name: "Accept as synced" })).toBeDisabled();
  });

  it("after a failed nudge, Dismiss keeps the confirmed offset and refetches", async () => {
    a.nudge.mockResolvedValueOnce({ ...cam1Sync, nudge_s: FRAME }).mockRejectedValueOnce(new ApiError(500, "boom", "disk full"));
    renderScreen("/p/p1/sync?rec=r1");
    const plus = await screen.findByRole("button", { name: "Nudge Cam 1 forward 1 frame" });
    await userEvent.click(plus);
    await userEvent.click(plus);
    expect(await screen.findByText("Nudge didn't save. disk full")).toBeInTheDocument();
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r1: { ...cam1Sync, nudge_s: FRAME } } }));
    const calls = a.getProject.mock.calls.length;
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(within(inspector()).getByText("+1 f nudge (+33.4 ms)")).toBeInTheDocument();
    await waitFor(() => expect(a.getProject.mock.calls.length).toBeGreaterThan(calls));
    expect(within(inspector()).getByText("+1 f nudge (+33.4 ms)")).toBeInTheDocument();
  });

  it("marks show what was marked; Use this offset fills the field for checking", async () => {
    renderScreen();
    const master = await screen.findByLabelText("Master time");
    await userEvent.clear(master);
    await userEvent.type(master, "0:18:42.300{Enter}");
    await userEvent.click(screen.getByRole("button", { name: "Mark master" }));
    expect(await screen.findByText(/^Marked 0:18:42\.300/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Re-mark master" })).toBeInTheDocument();
    const camera = screen.getByLabelText("Camera time");
    await userEvent.clear(camera);
    await userEvent.type(camera, "0:18:49.550{Enter}");
    await userEvent.click(screen.getByRole("button", { name: "Mark camera" }));
    await userEvent.click(screen.getByRole("button", { name: "Use this offset" }));
    expect(a.setManualOffset).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Offset (master time at recording start)")).toHaveValue("-0:00:07.250");
    await userEvent.click(screen.getByRole("button", { name: "Clear marks" }));
    expect(screen.queryByText(/^Marked/)).not.toBeInTheDocument();
  });

  it("asks before a hand-set offset replaces the engine's fit", async () => {
    a.setManualOffset.mockResolvedValue({ ...sync("manual", 1), offset_s: -64 });
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("listbox", { name: "Check points" });
    await userEvent.keyboard("m");
    const input = screen.getByLabelText("Offset (master time at recording start)");
    await userEvent.clear(input);
    await userEvent.type(input, "-0:01:04.000");
    await userEvent.click(screen.getByRole("button", { name: "Set offset" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("This replaces the engine's offset and drift. Re-run sync to restore it.");
    expect(a.setManualOffset).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Set offset" }));
    expect(a.setManualOffset).toHaveBeenCalledWith("p1", "r1", -64);
  });

  it("says why Sync all again is disabled", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { r1: sync("manual", 1), r2: sync("manual", 1), r3: sync("manual", 1) } }));
    renderScreen();
    expect(await screen.findByRole("button", { name: "Sync all again…" })).toBeDisabled();
    expect(screen.getByText("Nothing to sync: every recording is set by hand.")).toBeInTheDocument();
  });

  it("names the trace that failed and keeps the waveform", async () => {
    a.waveform.mockImplementation(async (_p, source) => {
      if (source === "master") return { peaks: [0, 0.5] };
      throw new ApiError(404, "not_found", "proxy not ready");
    });
    renderScreen("/p/p1/sync?rec=r1");
    expect(await screen.findByText("Couldn't load the camera waveform.")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /waveforms/ })).toBeInTheDocument();
  });

  it("says when the camera is silent in the window", async () => {
    a.waveform.mockImplementation(async (_p, source) => ({ peaks: source === "master" ? [0, 0.5] : [0, 0] }));
    renderScreen("/p/p1/sync?rec=r1");
    expect(await screen.findByText("No camera audio in this window")).toBeInTheDocument();
  });

  it("Starts includes the nudge, and the nudge buttons carry key hints", async () => {
    a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r1: { ...cam1Sync, offset_s: -64.68, nudge_s: 0.1 } } }));
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("grid", { name: "Recordings" });
    expect(within(rows()[2]).getByText("1:04.6 before the master")).toBeInTheDocument();
    expect(within(rows()[2]).queryByText(/nudged/)).toBeNull();
    expect(screen.getByRole("button", { name: "Nudge Cam 1 forward 1 frame" })).toHaveAttribute("title", "+1 f (⌥→)");
  });

  it("zooms the window with the segmented control and Z", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    const zoom = await screen.findByRole("radiogroup", { name: "Time span" });
    expect(within(zoom).getByRole("radio", { name: "4 s" })).toHaveAttribute("aria-checked", "true");
    a.getEnvelope.mockClear();
    await userEvent.keyboard("zz");
    expect(within(zoom).getByRole("radio", { name: "250 ms" })).toHaveAttribute("aria-checked", "true");
    const masterT = -64.68 + 130 * (1 - 17.8e-6);
    await waitFor(() => {
      const m = a.getEnvelope.mock.calls.filter((c) => c[1] === "master").pop()!; // 250 ms defaults to Beats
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
  it("setting an offset by hand keeps the view on the moment just marked", async () => {
    a.setManualOffset.mockImplementation(async () => {
      a.getProject.mockResolvedValue(set012({ sync: { ...set012().sync, r3: { ...sync("manual", 1), offset_s: -7.25 } } }));
      return { ...sync("manual", 1), offset_s: -7.25 };
    });
    renderScreen();
    const master = await screen.findByLabelText("Master time");
    await userEvent.clear(master);
    await userEvent.type(master, "0:18:42.300{Enter}");
    expect(screen.getByText("Window 0:18:40.300 – 0:18:44.300 (master)")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Offset (master time at recording start)"), "-0:00:07.250");
    await userEvent.click(screen.getByRole("button", { name: "Set offset" }));
    await waitFor(() => expect(within(rows()[0]).getByText("Set by hand")).toBeInTheDocument());
    expect(screen.getByText("Window 0:18:40.300 – 0:18:44.300 (master)")).toBeInTheDocument();
  });

  it("Space on Retry or Continue keeps its own meaning", async () => {
    a.waveform.mockRejectedValue(new ApiError(422, "waveform_failed", "boom"));
    renderScreen("/p/p1/sync?rec=r1");
    const retry = await screen.findByRole("button", { name: "Retry" });
    retry.focus();
    await userEvent.keyboard(" ");
    expect(screen.getByRole("button", { name: "Audition" })).toHaveAttribute("aria-pressed", "false");
    expect(player.prime).not.toHaveBeenCalled();
    screen.getByRole("button", { name: "Continue to Drops" }).focus();
    await userEvent.keyboard(" ");
    expect(screen.getByRole("button", { name: "Audition" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("dialog")).toHaveTextContent("still need review");
  });

  it("Space on a table row or a zoom button auditions, and the context is primed in the gesture", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("listbox", { name: "Check points" });
    rows()[2].focus();
    await userEvent.keyboard(" ");
    expect(screen.getByRole("button", { name: "Audition" })).toHaveAttribute("aria-pressed", "true");
    expect(player.prime).toHaveBeenCalledTimes(1);
    screen.getByRole("radio", { name: "1 s" }).focus();
    await userEvent.keyboard(" ");
    expect(screen.getByRole("button", { name: "Audition" })).toHaveAttribute("aria-pressed", "false");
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
    const row = rows()[1];
    const line = within(row).getByText("Weak match");
    expect(line).not.toHaveAttribute("title");
    expect(row.innerHTML).not.toContain("Only 3 of 9 windows agree.");
    expect(within(row).queryByText("Overlaps Cam 2 clip")).toBeNull();
    expect(within(row).queryByText("Placed by camera clock")).toBeNull();
    // rows that are fine stay quiet
    expect(within(rows()[2]).queryByText("Weak match")).toBeNull();
  });

  it("lists every reason in the inspector; Why? reveals the detail", async () => {
    a.getProject.mockResolvedValue(withReasons([warn("Weak match", "Only 3 of 9 windows agree."), warn("Overlaps Cam 2 clip", "Overlaps GX010025 by 4 s.", "overlaps_recording")]));
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("grid", { name: "Recordings" });
    const insp = within(inspector());
    expect(insp.getByText("Weak match")).toBeInTheDocument();
    expect(insp.getByText("Overlaps Cam 2 clip")).toBeInTheDocument();
    expect(insp.queryByText("Only 3 of 9 windows agree.")).not.toBeVisible();
    await userEvent.click(insp.getAllByText("Why?")[0]);
    expect(insp.getByText("Only 3 of 9 windows agree.")).toBeVisible();
    // the stats line is still there
    expect(insp.getByText(/48% confidence/)).toBeInTheDocument();
  });

  it("shows an info reason as a quiet note, not a warning", async () => {
    a.getProject.mockResolvedValue(withReasons([info]));
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("grid", { name: "Recordings" });
    const note = within(inspector()).getByText("Placed by camera clock");
    expect(note.closest("li")).toHaveClass("reason", "info");
    expect(note.closest("li")?.querySelector(".wi.warn")).toBeNull();
    // the table row has no warning line for an info-only result
    expect(within(rows()[1]).queryByText("Placed by camera clock")).toBeNull();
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

  it("keeps two overlap reasons apart, each naming its camera and clip, and puts warnings before notes", async () => {
    const ov = (ref: string): SyncReason => ({ code: "overlaps_recording", short: "Overlaps another clip", detail: `Overlaps ${ref} by 4 s.`, level: "warn", ref_recording_id: ref });
    const p = set012();
    p.cameras[0].recordings.push(rec("r1b", { files: ["/Volumes/T7/012/Card B/GX010021.MP4"] }));
    p.cameras[0].recordings[0].files = ["/Volumes/T7/012/Card A/GX010021.MP4"];
    p.sync.r2 = { ...cam2Sync, reasons: [info, ov("r1"), ov("r1b")] };
    a.getProject.mockResolvedValue(p);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("grid", { name: "Recordings" });
    const list = within(inspector()).getByRole("list", { name: "Why this needs a look" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent("Overlaps another clip · Cam 1 GX010021 (Card A)");
    expect(items[1]).toHaveTextContent("Overlaps another clip · Cam 1 GX010021 (Card B)");
    expect(items[2]).toHaveTextContent("Note: Placed by camera clock");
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
    const row = rows()[2];
    expect(within(row).queryByText("Old doubt")).toBeNull();
    expect(within(row).getByRole("img", { name: "Note: placed using camera clock" })).toBeInTheDocument();
  });

  it("says 'Checked by you' in the inspector after a decision, with no warning styling", async () => {
    const p = set012();
    p.sync.r1 = { ...cam1Sync, decision_rev: 1, reasons: [warn("Weak match", "Only 3 of 9.")] };
    a.getProject.mockResolvedValue(p);
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("grid", { name: "Recordings" });
    const insp = within(inspector());
    expect(insp.getByText("Checked by you")).toBeInTheDocument();
    expect(insp.getByText("Weak match").closest("li")).toHaveClass("info");
    expect(within(rows()[2]).queryByText("Weak match")).toBeNull();
  });
});


describe("Sync review: beats view", () => {
  const modes = () => screen.getByRole("radiogroup", { name: "Show" });
  const checked = () => within(modes()).getByRole("radio", { checked: true }).textContent;
  const zoomTo = (name: string) => userEvent.click(within(screen.getByRole("radiogroup", { name: "Time span" })).getByRole("radio", { name }));

  it("defaults to Waveform at 4 s and Beats at 1 s and 250 ms", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("radiogroup", { name: "Show" });
    expect(checked()).toBe("Waveform");
    expect(a.getEnvelope).not.toHaveBeenCalled();
    await zoomTo("1 s");
    expect(checked()).toBe("Beats");
    await zoomTo("250 ms");
    expect(checked()).toBe("Beats");
    await zoomTo("4 s");
    expect(checked()).toBe("Waveform");
  });

  it("keeps the chosen mode across zoom changes", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("radiogroup", { name: "Show" });
    await userEvent.click(within(modes()).getByRole("radio", { name: "Beats" }));
    expect(checked()).toBe("Beats");
    await zoomTo("1 s");
    await zoomTo("4 s");
    expect(checked()).toBe("Beats");
    await userEvent.click(within(modes()).getByRole("radio", { name: "Waveform" }));
    await zoomTo("250 ms");
    expect(checked()).toBe("Waveform");
  });

  it("toggles with B, not while typing", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("radiogroup", { name: "Show" });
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
    await screen.findByRole("listbox", { name: "Check points" });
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
    await screen.findByRole("listbox", { name: "Check points" });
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
    await screen.findByRole("listbox", { name: "Check points" });
    await userEvent.click(within(modes()).getByRole("radio", { name: "Beats" }));
    await waitFor(() => expect(a.getEnvelope.mock.calls.some((c) => c[1] === "r1")).toBe(true));
    const masterCalls = () => a.getEnvelope.mock.calls.filter((c) => c[1] === "master").map((c) => c.slice(2));
    const camCalls = () => a.getEnvelope.mock.calls.filter((c) => c[1] === "r1");
    const masterBefore = masterCalls();
    const camBefore = camCalls().at(-1)!;
    await userEvent.click(screen.getByRole("button", { name: "Nudge Cam 1 forward 1 frame" }));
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
    await screen.findByRole("radiogroup", { name: "Show" });
    await userEvent.click(within(modes()).getByRole("radio", { name: "Beats" }));
    expect(await screen.findByText("Couldn't load the camera beats.")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /beats/ })).toBeInTheDocument();
    a.getEnvelope.mockResolvedValue({ values: [0, 1], peak_abs: 0.1, full_peak_abs: 0.5 });
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByText("Couldn't load the camera beats.")).not.toBeInTheDocument());
  });

  it("does not switch with Ctrl or Cmd held", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("radiogroup", { name: "Show" });
    await userEvent.keyboard("{Control>}b{/Control}{Meta>}b{/Meta}");
    expect(checked()).toBe("Waveform");
  });

  it("keeps the old trace on screen (dimmed) while the other view loads, and says so", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("listbox", { name: "Check points" });
    await waitFor(() => expect(a.waveform).toHaveBeenCalled());
    a.getEnvelope.mockImplementation(() => new Promise(() => {}));
    await userEvent.keyboard("b");
    expect(checked()).toBe("Beats");
    const box = screen.getByRole("img", { name: /beats/ }).closest(".waveform")!;
    await waitFor(() => expect(box).toHaveClass("dim"));
    expect(screen.getByText("Beats view", { selector: '[aria-live], [aria-live] *' })).toBeInTheDocument();
  });

  it("explains how to read Beats, and only in Beats", async () => {
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("radiogroup", { name: "Show" });
    expect(screen.queryByText(/Bumps are kick-drum hits/)).not.toBeInTheDocument();
    await userEvent.keyboard("b");
    expect(screen.getByText("Bumps are kick-drum hits. In sync when the line peaks on the filled bumps.")).toBeInTheDocument();
    expect(screen.queryByText(/snare/)).not.toBeInTheDocument();
  });

  it("says no camera audio when the camera's full-band peak is below the floor", async () => {
    a.getEnvelope.mockImplementation(async (_p, source) =>
      source === "master" ? { values: [0, 1], peak_abs: 0.1, full_peak_abs: 0.5 } : { values: [0, 0, 0], peak_abs: 0, full_peak_abs: 0.0004 },
    );
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("radiogroup", { name: "Show" });
    await userEvent.keyboard("b");
    expect(await screen.findByText("No camera audio in this window")).toBeInTheDocument();
  });

  it("never claims no camera audio from a weak kick band alone", async () => {
    // A mic with weak bass, or low gain: almost no kick-band onset, but real audio.
    a.getEnvelope.mockImplementation(async (_p, source) =>
      source === "master" ? { values: [0, 1], peak_abs: 0.1, full_peak_abs: 0.5 } : { values: [0.2, 1, 0.8], peak_abs: 0.0008, full_peak_abs: 0.02 },
    );
    renderScreen("/p/p1/sync?rec=r1");
    await screen.findByRole("radiogroup", { name: "Show" });
    await userEvent.keyboard("b");
    await waitFor(() => expect(a.getEnvelope.mock.calls.some((c) => c[1] === "r1")).toBe(true));
    await waitFor(() => expect(screen.getByRole("img", { name: /beats/ }).closest(".waveform")).not.toHaveClass("dim"));
    expect(screen.queryByText("No camera audio in this window")).not.toBeInTheDocument();
  });
});

describe("Sync: tour", () => {
  beforeEach(() => localStorage.removeItem("setcut:tour:sync"));

  it("opens on a first visit; Skip tour remembers it", async () => {
    renderScreen();
    const card = await screen.findByRole("dialog", { name: "The list" });
    expect(card).toHaveTextContent("1 of 4");
    expect(card).toHaveTextContent("Everything that needs you is at the top.");
    await userEvent.click(within(card).getByRole("button", { name: "Skip tour" }));
    expect(screen.queryByRole("dialog", { name: "The list" })).not.toBeInTheDocument();
    expect(localStorage.getItem("setcut:tour:sync")).not.toBeNull();
  });

  it("walks the list, Listen, Nudge and Accept", async () => {
    expect(SYNC_TOUR.map((s) => [s.target, s.title, s.body])).toEqual([
      [".sync-list", "The list", "Everything that needs you is at the top."],
      [".sync-listen", "Listen", "Play: the master is in your left ear, this camera in your right."],
      [".sync-nudge", "Nudge", "Earlier or later until it sounds like one track."],
      [".sync-accept", "Accept", "When it sounds right, accept. You can undo it."],
    ]);
    localStorage.setItem("setcut:tour:sync", "1");
    renderScreen("/p/p1/sync?rec=r2");
    await screen.findByRole("button", { name: "Audition" });
    for (const step of SYNC_TOUR) expect(document.querySelector(step.target)).not.toBeNull();
  });

  it("Help → Show the Sync tour reopens it", async () => {
    localStorage.setItem("setcut:tour:sync", "1");
    renderScreen();
    await screen.findByRole("grid", { name: "Recordings" });
    expect(screen.queryByRole("dialog", { name: "The list" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Help" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Show the Sync tour" }));
    expect(await screen.findByRole("dialog", { name: "The list" })).toBeInTheDocument();
  });

  it("while it is open, ↓ and ⌘↵ do nothing", async () => {
    a.getProject.mockResolvedValue(allChecked());
    renderScreen();
    await screen.findByRole("dialog", { name: "The list" });
    const before = rows().findIndex((r) => r.getAttribute("aria-selected") === "true");
    await userEvent.keyboard("{ArrowDown}");
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    expect(rows().findIndex((r) => r.getAttribute("aria-selected") === "true")).toBe(before);
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/sync");
  });
});
