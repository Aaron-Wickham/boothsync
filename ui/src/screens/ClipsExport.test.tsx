import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Clip, ClipOp, ClipsExportResult, Edit, EditSettings, EditView, EngineEvent, Shot } from "../api/types";
import { FX } from "../lib/fxFixture";
import { ready } from "../test/analysisFixtures";
import { cam, media, project, rec, seeStepTours, sync } from "../test/fixtures";

const clipCalls = { getEdit: vi.fn(), generateEdit: vi.fn(), patchEditSettings: vi.fn(), patchShots: vi.fn(), patchEffects: vi.fn() };

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      getProject: vi.fn(), projectJobs: vi.fn(), health: vi.fn(), waveform: vi.fn(), getAnalysis: vi.fn(), patchOverrides: vi.fn(),
      getEdit: vi.fn(), generateEdit: vi.fn(), patchEditSettings: vi.fn(), patchShots: vi.fn(), patchEffects: vi.fn(), saveDefaultsFromProject: vi.fn(),
      getClips: vi.fn(), patchClips: vi.fn(), exportClips: vi.fn(), revealExport: vi.fn(), getFraming: vi.fn(), patchFraming: vi.fn(),
      clipEdit: vi.fn(),
    },
    subscribe: vi.fn(),
    startRender: vi.fn(),
    renderResult: vi.fn(),
  };
});

import { api, ApiError, renderResult, startRender, subscribe } from "../api/client";
import App from "../App";
import { resetFxPreview } from "../lib/useProgramEffects";

const a = vi.mocked(api);
const c = clipCalls;
let emit: (e: EngineEvent) => void = () => {};

const placed = (offset_s: number) => ({ ...sync("ok", 0.97), offset_s });
const set012 = () =>
  project({
    master_audio: { ...media("/Volumes/T7/012/master.wav"), duration_s: 2000 },
    cameras: [
      cam("Cam 1", [rec("r1", { files: ["/Volumes/CardA/GX010021.MP4"], duration_s: 2000 })], "c1"),
      { ...cam("Cam 2", [rec("r2", { files: ["/Volumes/T7/012/GX010044.MP4"], duration_s: 2000 })], "c2"), role: "dj_face" },
    ],
    sync: { r1: placed(0), r2: placed(0) },
  });

const settings: EditSettings = { energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] };
const shot = (start: number, end: number, camera_id: string, over: Partial<Shot> = {}): Shot => ({
  start, end, camera_id, recording_id: camera_id === "c1" ? "r1" : "r2", locked: false, part_id: null, cut: "beat", alive: 0.5, flags: [], effects: [], ...over,
});
const mkEdit = (shots: Shot[]): Edit => ({
  schema_version: 1, created_at: "2026-01-01T00:00:00Z", seed: 1, inputs_hash: "h", settings, shots,
  stats: { alive: 64, shots: shots.length, median_shot_beats: 8, shares: [] }, notes: [],
});
const SET_VIEW: EditView = {
  status: "ready", edit: mkEdit([shot(10, 410, "c1"), shot(410, 600, "c2"), shot(600, 1990, "c1")]), settings, effects: FX, footage: {}, blocked_reason: null, warning: null,
};
const SHOTS = [shot(406, 410, "c1", { part_id: "p2" }), shot(410, 430, "c2", { part_id: "p3", cut: "drop" }), shot(430, 448, "c1", { part_id: "p3" })];
const clipView = (over: Partial<EditView> = {}): EditView => ({
  status: "ready", edit: mkEdit(SHOTS), settings, effects: FX, footage: {}, blocked_reason: null, warning: null,
  clip: { id: "c", start: 406, end: 448, seconds: 42, in_range: true }, ...over,
});

const clip = (over: Partial<Clip> = {}): Clip => ({
  id: "c", start: 406, end: 448, name: "Song 1 · Drop 1", auto_name: true, source: "drop", song_id: "s1", song_label: "Song 1",
  drop_n: 1, bars: 21, drop_missing: false, drop_t: 410, created_at: "2026-01-01T00:00:00Z", seconds: 42, in_range: true, stale: false,
  has_edit: true, export_state: "never", fade_out_s: 2, edit_settings: null, effect_settings: null, last_export: null, ...over,
});
const FILE = "/x/exports/SET 012 · Song 1 · Drop 1 2026-11-18 2140.xml";
const ALL_FILE = "/x/exports/SET 012 clips 2026-11-18 2141.xml";
const exported = (over: Partial<Clip> = {}): Clip =>
  clip({ export_state: "current", last_export: { path: FILE, at: "2026-11-18T21:40:00Z", fingerprint: "f" }, ...over });
const tooLong = clip({ id: "x", name: "Song 1 · 0:12–1:36", start: 12, end: 96, seconds: 84, in_range: false, bars: 42, source: "span", drop_n: null, drop_t: null });
const tooShort = clip({ id: "y", name: "Song 2 · 3:00–3:11", start: 180, end: 191, seconds: 11, in_range: false, bars: 5, source: "span", drop_n: null, drop_t: null });
const answer = (over: Partial<ClipsExportResult> = {}): ClipsExportResult => ({ path: FILE, exported: ["c"], skipped: [], warnings: [], ...over });

function Where() {
  const l = useLocation();
  return <span data-testid="where">{l.pathname}</span>;
}
const renderAt = (path = "/p/p1/clips/c") =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <Where />
    </MemoryRouter>,
  );
const clipPanel = async () => within(await screen.findByRole("region", { name: "Clip" }));
const listPanel = async () => within(await screen.findByRole("region", { name: "Clips" }));
const key = (code: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(window, { code, key: init.key ?? code, ...init });
const clipOps = () => a.patchClips.mock.calls.map(([, ops]) => ops as ClipOp[]);
const loseEngine = () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  act(() => {
    emit({ type: "disconnected" } as EngineEvent);
    vi.advanceTimersByTime(3100);
  });
  vi.useRealTimers();
};

beforeEach(() => {
  vi.resetAllMocks();
  try {
    localStorage.clear();
  } catch {
    /* none */
  }
  seeStepTours();
  resetFxPreview();
  vi.mocked(subscribe).mockImplementation((cb) => {
    emit = cb;
    return () => {};
  });
  a.getProject.mockResolvedValue(set012());
  a.projectJobs.mockResolvedValue([]);
  a.waveform.mockResolvedValue({ peaks: [0, 0] });
  a.getAnalysis.mockResolvedValue(ready());
  a.getEdit.mockResolvedValue(SET_VIEW);
  a.getClips.mockResolvedValue({ clips: [clip()] });
  a.getFraming.mockResolvedValue({ framing: {}, people: {} });
  a.revealExport.mockResolvedValue(undefined);
  a.clipEdit.mockReturnValue(c);
  c.getEdit.mockResolvedValue(clipView());
  a.patchClips.mockImplementation(async (_id: string, ops: ClipOp[]) => {
    const op = ops[0];
    if (op.op === "set_fade_out") return { clips: [clip({ fade_out_s: op.seconds })], added: null, existing: null };
    if (op.op === "restore") return { clips: [clip({ fade_out_s: op.clips[0].fade_out_s })], added: null, existing: null };
    return { clips: [clip()], added: null, existing: null };
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("Export this clip", () => {
  it("is the one accent; it exports the clip alone, says what it saved, and the row then says Exported", async () => {
    a.exportClips.mockResolvedValue(answer());
    renderAt();
    const p = await clipPanel();
    const go = await p.findByRole("button", { name: "Export this clip" });
    expect(go).toHaveClass("primary");
    expect(p.queryByRole("button", { name: /^Export all/ })).toBeNull(); // on the list, not on an open clip
    expect(screen.getAllByRole("button").filter((b) => b.classList.contains("primary"))).toHaveLength(1);
    a.getClips.mockResolvedValue({ clips: [exported()] });
    fireEvent.click(go);
    await waitFor(() => expect(a.exportClips).toHaveBeenCalledWith("p1", ["c"]));
    const res = within(await p.findByRole("status", { name: "Export result" }));
    expect(res.getByText("SET 012 · Song 1 · Drop 1 2026-11-18 2140.xml")).toBeInTheDocument();
    // one line: how to open it in Premiere is the strip's (and this line's tooltip)
    expect(res.queryByText(/In Premiere/)).toBeNull();
    fireEvent.click(res.getByRole("button", { name: /show in Finder/ }));
    expect(a.revealExport).toHaveBeenCalledWith("p1", FILE);
    // the strip after export
    const strip = within(screen.getByRole("region", { name: "Next step" }));
    expect(await strip.findByText("Exported · in Premiere, File › Import")).toBeInTheDocument();
    a.revealExport.mockClear();
    fireEvent.click(strip.getByRole("button", { name: "Show in Finder" }));
    expect(a.revealExport).toHaveBeenCalledWith("p1", FILE);
    // back on the list, its row says Exported
    fireEvent.click(p.getByRole("link", { name: "All clips" }));
    const l = await listPanel();
    expect(await within(await l.findByRole("listitem", { name: "Song 1 · Drop 1" })).findByText("Exported")).toHaveClass("clip-state");
  });

  it("is off with the reason shown when the clip is too long", async () => {
    a.getClips.mockResolvedValue({ clips: [clip({ end: 470, seconds: 64, in_range: false, bars: 32 })] });
    renderAt();
    const p = await clipPanel();
    const go = await p.findByRole("button", { name: "Export this clip" });
    expect(go).toBeDisabled();
    expect(p.getByText("Too long for a Reel: 1:04")).toBeInTheDocument();
    expect(go).toHaveAccessibleDescription("Too long for a Reel: 1:04");
  });

  it("is off with the reason shown when the clip is too short", async () => {
    a.getClips.mockResolvedValue({ clips: [clip({ end: 417, seconds: 11, in_range: false, bars: 5 })] });
    renderAt();
    const p = await clipPanel();
    const go = await p.findByRole("button", { name: "Export this clip" });
    expect(go).toBeDisabled();
    expect(go).toHaveAccessibleDescription("Too short: 0:11");
  });

  it("is off while the clip needs a re-cut, and says so", async () => {
    a.getClips.mockResolvedValue({ clips: [clip({ stale: true })] });
    c.getEdit.mockResolvedValue(clipView({ status: "stale" }));
    renderAt();
    const p = await clipPanel();
    const go = await p.findByRole("button", { name: "Export this clip" });
    await waitFor(() => expect(go).toBeDisabled());
    expect(go).toHaveAccessibleDescription("Re-cut it first: something in it changed.");
  });

  it("is off while the clip's cuts are loading, and says so", async () => {
    c.getEdit.mockReturnValue(new Promise(() => {}));
    renderAt();
    const p = await clipPanel();
    const go = await p.findByRole("button", { name: "Export this clip" });
    expect(go).toBeDisabled();
    expect(p.getByText("Loading this clip's cuts…")).toBeInTheDocument();
    expect(go).toHaveAccessibleDescription("Loading this clip's cuts…");
  });

  it("a failed export says so plainly, with the engine's words under Details", async () => {
    a.exportClips.mockRejectedValue(new ApiError(500, "export_failed", "xmeml writer broke"));
    renderAt();
    const p = await clipPanel();
    fireEvent.click(await p.findByRole("button", { name: "Export this clip" }));
    const alert = within(await p.findByRole("alert"));
    expect(alert.getByText("Couldn't export. Try again.")).toBeInTheDocument();
    expect(alert.getByText("Details")).toBeInTheDocument();
    expect(alert.getByText("export_failed: xmeml writer broke")).toBeInTheDocument();
  });
});

/** with clips, Add a clip for every drop is in the list panel's ⋯ */
async function addEvery(l: ReturnType<typeof within>) {
  // the panel's one rare action: a plain button, not a menu of one
  fireEvent.click(await l.findByRole("button", { name: "Add a clip for every drop" }));
}

describe("Export all from the list", () => {
  it("exports every clip and lists the ones it left out, in plain words", async () => {
    a.getClips.mockResolvedValue({ clips: [clip(), tooLong, tooShort] });
    a.exportClips.mockResolvedValue(
      answer({
        path: ALL_FILE,
        skipped: [
          { id: "x", name: "Song 1 · 0:12–1:36", reason: "Too long for a Reel: 1:24" },
          { id: "y", name: "Song 2 · 3:00–3:11", reason: "Too short: 0:11" },
        ],
      }),
    );
    renderAt("/p/p1/clips");
    const p = await listPanel();
    fireEvent.click(await p.findByRole("button", { name: "Export all to Premiere" }));
    await waitFor(() => expect(a.exportClips).toHaveBeenCalledWith("p1", "all"));
    const res = within(await p.findByRole("status", { name: "Export result" }));
    expect(res.getByText("SET 012 clips 2026-11-18 2141.xml")).toBeInTheDocument();
    // the list already names what's left out and why: the result doesn't say it twice
    expect(p.getByText("“Song 1 · 0:12–1:36” is left out: it's longer than 60 s.")).toBeInTheDocument();
    expect(res.queryByText(/Song 1 · 0:12–1:36/)).toBeNull();
  });
});

describe("Fade out at the end", () => {
  it("is a row of presets, each one undo step", async () => {
    renderAt();
    const p = await clipPanel();
    const g = within(await p.findByRole("region", { name: "Fade out" }));
    expect(g.getAllByRole("radio").map((r) => r.textContent)).toEqual(["Off", "1 s", "2 s", "3 s", "4 s"]);
    expect(g.getByRole("radio", { name: "2 s" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(g.getByRole("radio", { name: "3 s" }));
    await waitFor(() => expect(clipOps()).toEqual([[{ op: "set_fade_out", id: "c", seconds: 3 }]]));
    await waitFor(() => expect(g.getByRole("radio", { name: "3 s" })).toHaveAttribute("aria-checked", "true"));
    key("KeyZ", { key: "z", metaKey: true });
    await waitFor(() => expect(clipOps()).toHaveLength(2));
    const [restore] = clipOps()[1];
    expect(restore.op === "restore" && restore.clips[0].fade_out_s).toBe(2);
    await waitFor(() => expect(g.getByRole("radio", { name: "2 s" })).toHaveAttribute("aria-checked", "true"));
  });

  it("a half-second fade in use shows as a choice of its own; Off says what it means", async () => {
    a.getClips.mockResolvedValue({ clips: [clip({ fade_out_s: 2.5 })] });
    const { unmount } = renderAt();
    let g = within(await (await clipPanel()).findByRole("region", { name: "Fade out" }));
    expect(g.getByRole("radio", { name: "2.5 s" })).toHaveAttribute("aria-checked", "true");
    unmount();
    a.getClips.mockResolvedValue({ clips: [clip({ fade_out_s: 0 })] });
    renderAt();
    g = within(await (await clipPanel()).findByRole("region", { name: "Fade out" }));
    const none = g.getByRole("radio", { name: "Off" });
    expect(none).toHaveAttribute("aria-checked", "true");
    expect(none).toHaveAttribute("title", "No fade: the music runs to the end.");
  });
});

describe("the list's export (carried review fixes)", () => {
  const two = [clip(), clip({ id: "d", name: "Song 2 · Drop 1", start: 600, end: 642, drop_t: 604 })];

  it("clears the result when a new export starts and when the clips change after it", async () => {
    a.getClips.mockResolvedValue({ clips: two });
    let finish: (r: ClipsExportResult) => void = () => {};
    a.exportClips.mockResolvedValueOnce(answer({ path: ALL_FILE, exported: ["c", "d"] }));
    renderAt("/p/p1/clips");
    const l = await listPanel();
    fireEvent.click(await l.findByRole("button", { name: "Export all to Premiere" }));
    expect(await l.findByRole("status", { name: "Export result" })).toBeInTheDocument();
    // a second export: the old result goes as it starts
    a.exportClips.mockImplementationOnce(() => new Promise<ClipsExportResult>((r) => (finish = r)));
    fireEvent.click(l.getByRole("button", { name: /^Export all/ }));
    await waitFor(() => expect(l.queryByRole("status", { name: "Export result" })).toBeNull());
    act(() => finish(answer({ path: ALL_FILE, exported: ["c", "d"] })));
    expect(await l.findByRole("status", { name: "Export result" })).toBeInTheDocument();
    // a clip changes (renamed elsewhere): the result no longer says what's in the file
    a.getClips.mockResolvedValue({ clips: [two[0], { ...two[1], name: "Closing drop", auto_name: false }] });
    act(() => emit({ type: "project_changed", project_id: "p1" } as EngineEvent));
    await waitFor(() => expect(l.queryByRole("status", { name: "Export result" })).toBeNull());
  });

  it("keeps the result when the only change is the export itself", async () => {
    a.getClips.mockResolvedValue({ clips: two });
    a.exportClips.mockResolvedValue(answer({ path: ALL_FILE, exported: ["c", "d"] }));
    renderAt("/p/p1/clips");
    const l = await listPanel();
    a.getClips.mockResolvedValue({ clips: two.map((x) => ({ ...x, export_state: "current" as const, has_edit: true, last_export: { path: ALL_FILE, at: "t", fingerprint: "f" } })) });
    fireEvent.click(await l.findByRole("button", { name: "Export all to Premiere" }));
    expect(await l.findByRole("status", { name: "Export result" })).toBeInTheDocument();
    await waitFor(() => expect(within(screen.getByRole("listitem", { name: "Song 2 · Drop 1" })).getByText("Exported")).toBeInTheDocument());
    expect(l.getByRole("status", { name: "Export result" })).toBeInTheDocument();
  });

  it("with the engine lost, Add and Export all are off with the reason shown", async () => {
    a.getClips.mockResolvedValue({ clips: two });
    renderAt("/p/p1/clips");
    const l = await listPanel();
    const go = await l.findByRole("button", { name: "Export all to Premiere" });
    loseEngine();
    await waitFor(() => expect(go).toBeDisabled());
    expect(go).toHaveAccessibleDescription("Reconnecting to the engine…");
    expect(l.getByRole("button", { name: "Add a clip for every drop" })).toBeDisabled();
    expect(l.getByText("Reconnecting to the engine…")).toBeVisible();
  });

  it("says Every drop already has a clip only when the engine says it added none", async () => {
    a.getClips.mockResolvedValue({ clips: two });
    a.patchClips.mockResolvedValueOnce({ clips: two, added: [], existing: null });
    renderAt("/p/p1/clips");
    const l = await listPanel();
    await addEvery(l);
    await waitFor(() => expect(screen.getByTestId("tl-live")).toHaveTextContent("Every drop already has a clip."));
  });

  it("with no drops in the set, says to find drops first and links to Drops", async () => {
    a.getClips.mockResolvedValue({ clips: [] });
    a.patchClips.mockResolvedValue({ clips: [], added: [], existing: null });
    renderAt("/p/p1/clips");
    const l = await listPanel();
    // the first visit already asked, and says so without a click
    expect(await l.findByText("No drops yet. Find drops first.", { exact: false })).toBeVisible();
    fireEvent.click(await l.findByRole("button", { name: "Add a clip for every drop" }));
    expect(await l.findByText("No drops yet. Find drops first.", { exact: false })).toBeVisible();
    expect(l.getByRole("link", { name: "Go to Drops" })).toHaveAttribute("href", "/p/p1/drops");
    expect(screen.getByTestId("tl-live")).not.toHaveTextContent("Every drop already has a clip.");
  });

  it("a no_analysis refusal says why, with no Try again", async () => {
    a.getClips.mockResolvedValue({ clips: two });
    a.patchClips.mockRejectedValueOnce(new ApiError(409, "no_analysis", "Wait for the music analysis to finish, then try again."));
    renderAt("/p/p1/clips");
    const l = await listPanel();
    await addEvery(l);
    const alert = await l.findByRole("alert");
    expect(alert).toHaveTextContent("Wait for the music analysis to finish, then add the clips.");
    expect(alert).not.toHaveTextContent("Try again");
  });

  it("says nothing about drops when the answer has no list of added clips", async () => {
    a.getClips.mockResolvedValue({ clips: two });
    a.patchClips.mockResolvedValueOnce({ clips: two, added: null, existing: null });
    renderAt("/p/p1/clips");
    const l = await listPanel();
    await addEvery(l);
    await waitFor(() => expect(a.patchClips).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.getByTestId("tl-live")).not.toHaveTextContent("Every drop already has a clip.");
  });
});

describe("the Clips tour", () => {
  it("opens once with a clip open: the clips, the length and framing", async () => {
    localStorage.removeItem("boothsync:tour:clips");
    renderAt();
    expect(await screen.findByRole("dialog", { name: "Your clips" })).toBeInTheDocument();
    for (const n of ["Length", "Framing"]) {
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Next" }));
      expect(await screen.findByRole("dialog", { name: n })).toBeInTheDocument();
    }
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Done" }));
    expect(localStorage.getItem("boothsync:tour:clips")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Help" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Show the Clips tour" }));
    expect(await screen.findByRole("dialog", { name: "Your clips" })).toBeInTheDocument();
  });

  it("does not open on the list: its marks are on an open clip", async () => {
    localStorage.removeItem("boothsync:tour:clips");
    renderAt("/p/p1/clips");
    await listPanel();
    await screen.findByRole("listitem", { name: "Song 1 · Drop 1" });
    expect(screen.queryByRole("dialog", { name: "Your clips" })).toBeNull();
  });

  it("is not in Help on the list (its cards would point at nothing)", async () => {
    renderAt("/p/p1/clips");
    await listPanel();
    await screen.findByRole("listitem", { name: "Song 1 · Drop 1" });
    // with no tour to offer, Help opens the shortcut sheet directly (no menu of one)
    fireEvent.click(screen.getByRole("button", { name: "Help" }));
    expect(await screen.findByRole("dialog", { name: "Keyboard shortcuts" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Show the Clips tour" })).toBeNull();
  });

  it("the ? sheet has the Clips keys", async () => {
    renderAt();
    await clipPanel();
    key("Slash", { key: "?", shiftKey: true });
    const sheet = within(await screen.findByRole("dialog", { name: "Keyboard shortcuts" }));
    const group = within(sheet.getByRole("heading", { name: "Clips" }).closest("section")!);
    for (const k of ["[ ]", "F", "Esc"]) expect(group.getByText(k)).toBeInTheDocument();
  });
});

describe("Clips: MP4 renders and written files", () => {
  const job = (over: Partial<import("../api/types").Job>): import("../api/types").Job => ({ id: "j1", kind: "render", project_id: "p1", target: "c", status: "queued", progress: 0, message: "", error: null, ...over });

  it("Save as MP4 on an open clip starts a render job; its progress shows with Cancel, then the file", async () => {
    vi.mocked(startRender).mockResolvedValue(job({}));
    vi.mocked(renderResult).mockResolvedValue({ path: "/x/exports/SET 012 · Song 1 · Drop 1 2026-11-22 1600.mp4", seconds: 42, encoder: "h264", frames: 1260, notes: [] });
    renderAt();
    const p = await clipPanel();
    const go = await p.findByRole("button", { name: "Save as MP4" });
    expect(go).not.toHaveClass("primary");
    fireEvent.click(go);
    expect(startRender).toHaveBeenCalledWith("p1", { clip_id: "c" });
    act(() => emit({ type: "job", job: job({ status: "running", progress: 0.5 }) }));
    expect(await p.findByRole("progressbar", { name: "Rendering MP4" })).toHaveAttribute("aria-valuenow", "50");
    expect(p.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    act(() => emit({ type: "job", job: job({ status: "done", progress: 1 }) }));
    expect(await p.findByText("SET 012 · Song 1 · Drop 1 2026-11-22 1600.mp4")).toBeInTheDocument();
    fireEvent.click(within(p.getByRole("group", { name: "Render" })).getByRole("button", { name: "Show in Finder" }));
    expect(a.revealExport).toHaveBeenCalledWith("p1", "/x/exports/SET 012 · Song 1 · Drop 1 2026-11-22 1600.mp4");
    fireEvent.click(within(p.getByRole("group", { name: "Render" })).getByRole("button", { name: "Play" }));
    expect(p.getByLabelText("Rendered SET 012 · Song 1 · Drop 1 2026-11-22 1600.mp4").getAttribute("src"))
      .toBe(`/api/projects/p1/export/renders/${encodeURIComponent("SET 012 · Song 1 · Drop 1 2026-11-22 1600.mp4")}`);
  });

  it("Save all as MP4 starts one render per clip that can go, and follows them in one bar", async () => {
    a.getClips.mockResolvedValue({ clips: [clip(), clip({ id: "d", name: "Song 2 · Drop 1", start: 600, end: 640 }), tooLong] });
    vi.mocked(renderResult).mockResolvedValue({ path: "/x/exports/c.mp4", seconds: 40, encoder: "h264", frames: 1200, notes: [] });
    vi.mocked(startRender).mockImplementation(async (_p, what) => job({ id: `j-${"clip_id" in what ? what.clip_id : "set"}`, target: "clip_id" in what ? what.clip_id : "full_set" }));
    renderAt("/p/p1/clips");
    const l = await listPanel();
    fireEvent.click(await l.findByRole("button", { name: "Save all as MP4" }));
    await waitFor(() => expect(vi.mocked(startRender).mock.calls.map(([, w]) => w)).toEqual([{ clip_id: "c" }, { clip_id: "d" }]));
    act(() => emit({ type: "job", job: job({ id: "j-c", status: "done", progress: 1 }) }));
    act(() => emit({ type: "job", job: job({ id: "j-d", target: "d", status: "running", progress: 0.5 }) }));
    expect(await l.findByRole("progressbar", { name: "Rendering MP4s" })).toHaveAttribute("aria-valuenow", "75");
    expect(l.getByText("Rendering 2 of 2")).toBeInTheDocument();
    act(() => emit({ type: "job", job: job({ id: "j-d", target: "d", status: "done", progress: 1 }) }));
    expect(await l.findByText("2 MP4s rendered")).toBeInTheDocument();
  });

  it("a clip export lists its poster frames and keeps the crowd folder line only with the crowd on", async () => {
    a.exportClips.mockResolvedValue(answer({ posters: ["/x/exports/p/Song 1 · Drop 1.jpg"] }));
    a.getClips.mockResolvedValue({ clips: [clip()], crowd: { camera_id: null, level: "low", custom_db: -15 } });
    renderAt();
    const p = await clipPanel();
    fireEvent.click(await p.findByRole("button", { name: "Export this clip" }));
    const fold = await p.findByRole("button", { name: /Also saved/ });
    expect(fold).toHaveTextContent("1 poster");
    expect(p.getByText("Keep the crowd folder with this file.")).toBeInTheDocument();
  });
});
