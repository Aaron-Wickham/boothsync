import { act, cleanup as cleanupRender, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { within } from "../test/rows";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Clip, Edit, EditNote, EditSettings, EditView, Shot, ShotOp } from "../api/types";
import { FX } from "../lib/fxFixture";
import { ready } from "../test/analysisFixtures";
import { toggleView, viewIsOn } from "../test/viewMenu";
import { cam, media, project, rec, seeStepTours, sync } from "../test/fixtures";

const clipCalls = { getEdit: vi.fn(), generateEdit: vi.fn(), patchEditSettings: vi.fn(), patchShots: vi.fn(), patchEffects: vi.fn(), applyMotionPreset: vi.fn() };

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    videoApi: { ...actual.videoApi, get: async () => (await import("../test/videoFixtures")).videoView({}, { for: "clip" }) },
    api: {
      ...actual.api,
      getProject: vi.fn(), projectJobs: vi.fn(), health: vi.fn(), waveform: vi.fn(), getAnalysis: vi.fn(), patchOverrides: vi.fn(),
      getEdit: vi.fn(), generateEdit: vi.fn(), patchEditSettings: vi.fn(), patchShots: vi.fn(), patchEffects: vi.fn(), saveDefaultsFromProject: vi.fn(),
      getClips: vi.fn(), patchClips: vi.fn(), exportClips: vi.fn(), revealExport: vi.fn(), getFraming: vi.fn(), patchFraming: vi.fn(),
      clipEdit: vi.fn(),
    },
    subscribe: vi.fn(() => () => {}),
  };
});

import { api, ApiError } from "../api/client";
import App from "../App";
import { resetFxPreview } from "../lib/useProgramEffects";

const a = vi.mocked(api);
const c = clipCalls;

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
const mkEdit = (shots: Shot[], notes: EditNote[] = []): Edit => ({
  schema_version: 1, created_at: "2026-01-01T00:00:00Z", seed: 1, inputs_hash: "h", settings, shots,
  stats: { alive: 64, shots: shots.length, median_shot_beats: 8, shares: [] }, notes,
});
const SET_VIEW: EditView = {
  status: "ready", edit: mkEdit([shot(10, 410, "c1"), shot(410, 600, "c2"), shot(600, 1990, "c1")]), settings, effects: FX, footage: {}, blocked_reason: null, warning: null,
};
/** the clip: 406–448 s around the fixture's drop at 410 (42 s, 21 bars at 120 BPM) */
const SHOTS = [shot(406, 410, "c1", { part_id: "p2" }), shot(410, 430, "c2", { part_id: "p3", cut: "drop" }), shot(430, 448, "c1", { part_id: "p3" })];
const span = (start: number, end: number) => ({ id: "c", start, end, seconds: end - start, in_range: end - start >= 15 && end - start <= 60 });
const clipView = (shots: Shot[] = SHOTS, over: Partial<EditView> = {}, notes: EditNote[] = []): EditView => ({
  status: "ready", edit: mkEdit(shots, notes), settings, effects: FX, footage: {}, blocked_reason: null, warning: null,
  clip: span(shots[0].start, shots[shots.length - 1].end), ...over,
});
const NO_EDIT: EditView = { status: "none", edit: null, settings, effects: FX, footage: {}, blocked_reason: null, warning: null, clip: span(406, 448) };

const clip = (over: Partial<Clip> = {}): Clip => ({
  id: "c", start: 406, end: 448, name: "Song 1 · Drop 1", auto_name: true, source: "drop", song_id: "s1", song_label: "Song 1",
  drop_n: 1, bars: 21, drop_missing: false, drop_t: 410, created_at: "2026-01-01T00:00:00Z", seconds: 42, in_range: true, stale: false,
  has_edit: true, export_state: "never", fade_out_s: 2, edit_settings: null, effect_settings: null, last_export: null, ...over,
});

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
/** the clip's own cuts have loaded: their row is there */
const cutsRow = () => screen.findByTestId("edit-head");
const panel = async () => within(await screen.findByRole("region", { name: "Clip" }));
const handle = (edge: "Start" | "End") => screen.findByRole("button", { name: `${edge} of the clip. Arrow keys move it one beat, Shift one bar.` });
const spanOps = () => c.patchShots.mock.calls.map(([ops]) => ops as ShotOp[]);
const key = (code: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(window, { code, key: init.key ?? code, ...init });

beforeEach(() => {
  vi.resetAllMocks();
  try {
    localStorage.clear();
  } catch {
    /* none */
  }
  seeStepTours();
  resetFxPreview();
  a.getProject.mockResolvedValue(set012());
  a.projectJobs.mockResolvedValue([]);
  a.waveform.mockResolvedValue({ peaks: [0, 0] });
  a.getAnalysis.mockResolvedValue(ready());
  a.getEdit.mockResolvedValue(SET_VIEW);
  a.getClips.mockResolvedValue({ clips: [clip()] });
  a.getFraming.mockResolvedValue({ framing: {}, people: {} });
  a.clipEdit.mockReturnValue(c);
  c.getEdit.mockResolvedValue(clipView());
  // set_span answers with the asked span, the last cut stretched or trimmed to it
  c.patchShots.mockImplementation(async (ops: ShotOp[]) => {
    const op = ops[0];
    if (op.op === "set_span") {
      const shots = [{ ...SHOTS[0], start: op.start }, SHOTS[1], { ...SHOTS[2], end: op.end }];
      return clipView(shots);
    }
    if (op.op === "restore") return clipView(op.edit.shots);
    return clipView();
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("one clip open", () => {
  it("shows the clip's name, length and drop, its own rows, and the drop labelled where it lands", async () => {
    renderAt();
    const p = await panel();
    expect(await screen.findByRole("heading", { name: "Song 1 · Drop 1" })).toBeInTheDocument();
    expect(await p.findByText("21 bars · 0:42")).toBeInTheDocument();
    expect(p.getByText("Changes here never touch your full set.")).toBeInTheDocument();
    expect(a.clipEdit).toHaveBeenCalledWith("p1", "c");
    await cutsRow();
    expect(within(await screen.findByTestId("clip-handles")).getByText("Drop at 0:04")).toBeInTheDocument();
    expect(await screen.findByText("End · 0:42 · 21 bars")).toBeInTheDocument();
    // the clip panel's one accent is Save clip
    expect(p.queryAllByRole("button").filter((b) => b.classList.contains("primary")).map((b) => b.textContent)).toEqual(["Save clip"]);
  });

  it("reads as one line a setting, one open at a time, the watermark included", async () => {
    renderAt();
    const p = await panel();
    await cutsRow();
    const row = (name: string) => p.getByRole("button", { name, expanded: name === "Framing" });
    for (const [name, value] of [["Cuts", /^Every \d+ beats$/], ["Length", "21 bars · 0:42"], ["Crowd sound", "Off"], ["Fade out", "2 s"], ["Watermark", "Off"]] as const) {
      expect(row(name)).toHaveAccessibleDescription(value);
    }
    fireEvent.click(row("Watermark"));
    expect(p.getByRole("button", { name: "Watermark", expanded: true })).toBeInTheDocument();
    expect(p.getByText("On every clip. The full set has its own.")).toBeInTheDocument();
    expect(p.getByRole("button", { name: "Framing", expanded: false })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { expanded: true }).filter((b) => b.classList.contains("ui-sum-hit"))).toHaveLength(1);
  });

  it("has a timeline of just this clip: 0:00 at its start, no songs or sections rows, and only a little of the set around it", async () => {
    renderAt();
    await cutsRow();
    const rows = [...screen.getByTestId("tracks").querySelectorAll("[data-row]")].map((e) => (e as HTMLElement).dataset.row);
    expect(rows).toEqual(["music", "cuts", "motion", "cameras"]);
    expect(screen.queryByTestId("parts-row")).toBeNull();
    const ph = screen.getByRole("slider", { name: "Playhead" });
    // 42 s long: 6.3 s of the set shows at each side
    expect(ph).toHaveAttribute("aria-valuemin", "399.7");
    expect(ph).toHaveAttribute("aria-valuemax", "454.3");
    await waitFor(() => expect(ph.getAttribute("aria-valuetext")).toMatch(/^00:00:00/));
    expect(within(screen.getByTestId("ruler")).getByText("0:00")).toBeInTheDocument();
    key("End");
    await waitFor(() => expect(Number(ph.getAttribute("aria-valuenow"))).toBeLessThanOrEqual(454.3));
  });

  it("the previous and next arrows go through the clips in the cards' order", async () => {
    a.getClips.mockResolvedValue({ clips: [clip({ rank: 2 }), clip({ id: "d", name: "Song 2 · Drop 1", start: 900, end: 942, rank: 1 })] });
    renderAt();
    expect(await screen.findByText("2 of 2")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next clip" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Previous clip" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/clips/d"));
    expect(await screen.findByText("1 of 2")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous clip" })).toBeDisabled();
  });

  it("dragging the end handle past the clip pulls more of the set in", async () => {
    renderAt();
    const end = await handle("End");
    await cutsRow();
    // 1000 px over 399.7 to 454.3: 448 is at 884.6; 452 is 73 px further on
    fireEvent.pointerDown(end, { clientX: 885, pointerId: 1, button: 0 });
    fireEvent.pointerMove(window, { clientX: 958, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 958, pointerId: 1 });
    await waitFor(() => expect(spanOps()).toHaveLength(1));
    const op = spanOps()[0][0] as { op: string; start: number; end: number };
    expect(op).toMatchObject({ op: "set_span", start: 406 });
    expect(op.end).toBeCloseTo(452, 0);
    // the picture stays on the clip's last frame, not past its end
    const at = Number(screen.getByRole("slider", { name: "Playhead" }).getAttribute("aria-valuenow"));
    expect(at).toBeLessThan(op.end);
    expect(at).toBeGreaterThan(op.end - 0.1);
    // the timeline grows with it, so it can be pulled further
    await waitFor(() => expect(Number(screen.getByRole("slider", { name: "Playhead" }).getAttribute("aria-valuemax"))).toBeGreaterThan(457));
  });

  it("the clip is renamed at the top of its page: the pencil opens the field, ↵ saves", async () => {
    a.patchClips.mockResolvedValue({ clips: [{ ...clip(), name: "Big one", auto_name: false }], added: [], existing: null } as never);
    renderAt();
    await screen.findByRole("heading", { name: "Song 1 · Drop 1" });
    fireEvent.click(screen.getByRole("button", { name: "Rename this clip" }));
    const field = screen.getByRole("textbox", { name: "Clip name" });
    expect(field).toHaveFocus();
    fireEvent.change(field, { target: { value: "Big one" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(a.patchClips).toHaveBeenCalledWith("p1", [expect.objectContaining({ op: "rename", id: "c", name: "Big one" })]));
    expect(await screen.findByRole("heading", { name: "Big one" })).toBeInTheDocument();
  });

  it("makes the clip's first edit by copying the set's cuts, and says when they are fresh", async () => {
    c.getEdit.mockResolvedValue(NO_EDIT);
    c.generateEdit.mockResolvedValue(clipView(SHOTS, {}, [{ code: "fresh_not_copied", text: "Your full set has no cuts here yet, so these cuts are fresh.", camera_id: null }]));
    renderAt();
    const p = await panel();
    await waitFor(() => expect(c.generateEdit).toHaveBeenCalledWith({ copy: true }));
    expect(c.generateEdit).toHaveBeenCalledTimes(1);
    expect(await p.findByText("Your full set has no cuts here yet, so these cuts are fresh.")).toBeInTheDocument();
  });

  it("a focused handle moves one beat with ← →, a bar with ⇧, each one set_span", async () => {
    renderAt();
    const end = await handle("End");
    await cutsRow();
    fireEvent.keyDown(end, { key: "ArrowRight" });
    await waitFor(() => expect(spanOps()).toEqual([[{ op: "set_span", start: 406, end: 448.5 }]]));
    expect(await screen.findByText("End · 0:42 · 21.25 bars")).toBeInTheDocument();
    fireEvent.keyDown(await handle("Start"), { key: "ArrowLeft", shiftKey: true });
    await waitFor(() => expect(spanOps()[1]).toEqual([{ op: "set_span", start: 404, end: 448.5 }]));
  });

  it("a handle stops at 60 s and at 15 s, and the panel says so", async () => {
    c.getEdit.mockResolvedValue(clipView([shot(406, 430, "c1"), shot(430, 466, "c2")]));
    a.getClips.mockResolvedValue({ clips: [clip({ end: 466, seconds: 60, bars: 30 })] });
    renderAt();
    const p = await panel();
    fireEvent.keyDown(await handle("End"), { key: "ArrowRight" });
    expect(await p.findByText("A Reel is 60 s at most")).toBeInTheDocument();
    key("BracketLeft", { key: "[" }); // [ : the start a beat earlier
    await act(async () => {});
    expect(c.patchShots).not.toHaveBeenCalled();
  });

  it("Length is a choice of bars: the current 21 shows chosen among 8 12 16 24, and 24 moves the end by 3 bars", async () => {
    renderAt();
    const p = await panel();
    await cutsRow();
    const g = within(await p.findByRole("radiogroup", { name: "Length in bars" }));
    expect(g.getAllByRole("radio").map((r) => r.textContent)).toEqual(["8", "12", "16", "21", "24"]);
    expect(g.getByRole("radio", { name: "21" })).toHaveAttribute("aria-checked", "true");
    expect(p.queryByRole("button", { name: /(bar|beat) (earlier|later)/i })).toBeNull();
    fireEvent.click(g.getByRole("radio", { name: "24" }));
    await waitFor(() => expect(spanOps()[0]).toEqual([{ op: "set_span", start: 406, end: 454 }]));
    expect(await p.findByText("24 bars · 0:48")).toBeInTheDocument();
  });

  it("[ and ] move the start and end handle a beat, ⇧ a bar", async () => {
    renderAt();
    await cutsRow();
    await handle("End");
    key("BracketLeft", { key: "[" });
    await waitFor(() => expect(spanOps()[0]).toEqual([{ op: "set_span", start: 405.5, end: 448 }]));
    key("BracketRight", { key: "}", shiftKey: true });
    await waitFor(() => expect(spanOps()[1]).toEqual([{ op: "set_span", start: 405.5, end: 450 }]));
  });

  it("the full set's keys do nothing while a clip is open: S, D, B, R, ⌫, C, ⇧N and ⌥[ ⌥]", async () => {
    renderAt();
    await cutsRow();
    await handle("End");
    const at = document.querySelector('[data-testid="where"]')?.textContent;
    for (const [code, init] of [["KeyS", { key: "s" }], ["KeyD", { key: "d" }], ["KeyB", { key: "b" }], ["KeyR", { key: "r" }], ["Backspace", { key: "Backspace" }], ["KeyC", { key: "c" }], ["KeyN", { key: "N", shiftKey: true }], ["BracketRight", { key: "‘", altKey: true }], ["BracketLeft", { key: "“", altKey: true }]] as [string, KeyboardEventInit][]) key(code, init);
    await act(async () => {});
    expect(a.patchOverrides).not.toHaveBeenCalled();
    expect(a.patchClips).not.toHaveBeenCalled();
    expect(spanOps()).toEqual([]);
    expect(document.querySelector('[data-testid="where"]')?.textContent).toBe(at);
  });

  it("undo after a length change puts the span and the cuts back", async () => {
    renderAt();
    const p = await panel();
    await cutsRow();
    key("BracketRight", { key: "}", shiftKey: true }); // ⇧] : the end a bar later
    expect(await p.findByText("22 bars · 0:44")).toBeInTheDocument();
    key("KeyZ", { key: "z", metaKey: true });
    await waitFor(() => expect(spanOps()).toHaveLength(2));
    const [restore] = spanOps()[1];
    expect(restore.op).toBe("restore");
    expect(restore.op === "restore" && restore.edit.shots).toEqual(SHOTS);
    expect(await p.findByText("21 bars · 0:42")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("tl-live")).toHaveTextContent("Undid: Change the clip's length."));
  });

  it("a clip's change is still one ⌘Z away after the clip closes, sent through that clip's own routes", async () => {
    renderAt();
    const p = await panel();
    await cutsRow();
    key("BracketRight", { key: "}", shiftKey: true }); // ⇧] : the end a bar later
    expect(await p.findByText("22 bars · 0:44")).toBeInTheDocument();
    c.getEdit.mockReturnValue(c.patchShots.mock.results[0].value); // the clip's edit as the change left it
    key("Escape");
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(/^\/p\/p1\/clips$/));
    key("KeyZ", { key: "z", metaKey: true });
    await waitFor(() => expect(spanOps()).toHaveLength(2));
    const [restore] = spanOps()[1];
    expect(restore.op === "restore" && restore.edit.shots).toEqual(SHOTS);
    expect(a.clipEdit).toHaveBeenLastCalledWith("p1", "c");
    await waitFor(() => expect(screen.getByTestId("tl-live")).toHaveTextContent("Undid: Change the clip's length in “Song 1 · Drop 1”."));
  });

  it("a clip's steps come back when it opens again", async () => {
    renderAt();
    const p = await panel();
    await cutsRow();
    key("BracketRight", { key: "}", shiftKey: true }); // ⇧] : the end a bar later
    expect(await p.findByText("22 bars · 0:44")).toBeInTheDocument();
    c.getEdit.mockReturnValue(c.patchShots.mock.results[0].value);
    key("Escape");
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(/^\/p\/p1\/clips$/));
    fireEvent.click(await screen.findByRole("button", { name: /^Open Song 1 · Drop 1, / }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(/^\/p\/p1\/clips\/c$/));
    const back = await panel();
    expect(await back.findByText("22 bars · 0:44")).toBeInTheDocument();
    key("KeyZ", { key: "z", metaKey: true });
    await waitFor(() => expect(spanOps()).toHaveLength(2));
    expect(spanOps()[1][0].op).toBe("restore");
    await waitFor(() => expect(screen.getByTestId("tl-live")).toHaveTextContent("Undid: Change the clip's length."));
  });

  it("a clip op does not ask for the set's edit again or change it", async () => {
    renderAt();
    await panel();
    await cutsRow();
    const loads = a.getEdit.mock.calls.length;
    key("BracketRight", { key: "]" }); // ] : the end a beat later
    await waitFor(() => expect(c.patchShots).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(a.getEdit.mock.calls.length).toBe(loads);
    expect(a.patchShots).not.toHaveBeenCalled();
    expect(a.generateEdit).not.toHaveBeenCalled();
  });

  it("its Cuts ladder starts at Whole clip and has no song or section type level", async () => {
    renderAt();
    const p = await panel();
    const toggle = await p.findByRole("button", { name: /^Cuts/ });
    expect(p.getByRole("button", { name: /^Motion/ }).textContent).toMatch(/^Motion\s*(Off|Low|Medium|High|Custom)/);
    expect(toggle).toHaveTextContent("Every 8 beats");
    fireEvent.click(toggle);
    const crumbs = () => within(p.getByRole("navigation", { name: "Editing level" })).getAllByRole("button").map((b) => b.textContent);
    // nowhere to go back to yet: the ladder shows from the second level
    expect(p.queryByRole("navigation", { name: "Editing level" })).toBeNull();
    expect(p.queryByText("Section types")).toBeNull();
    // one cut: Whole clip › its section › the cut, no "All drops" between
    const lane = within(screen.getByRole("group", { name: "Cuts" }));
    fireEvent.click(lane.getAllByRole("button", { name: /^Cut 3, / })[0]);
    await waitFor(() => expect(crumbs()[crumbs().length - 1]).toBe("Cut 3"));
    expect(crumbs()[0]).toBe("Whole clip");
    expect(crumbs()).not.toContain("All drops");
  });

  it("Esc goes back to the list when nothing is selected", async () => {
    renderAt();
    await panel();
    await cutsRow();
    key("Escape");
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(/^\/p\/p1\/clips$/));
  });

  it("a stale clip offers Re-cut this clip, which makes it again keeping its locks", async () => {
    c.getEdit.mockResolvedValue(clipView(SHOTS, { status: "stale" }));
    c.generateEdit.mockResolvedValue(clipView());
    renderAt();
    const p = await panel();
    // said once, beside Re-cut this clip; Save clip waits for it and points at those words
    expect(await p.findAllByText("Re-cut it first: the song map or sync changed.")).toHaveLength(1);
    const go = p.getByRole("button", { name: "Save clip" });
    expect(go).toBeDisabled();
    expect(go).toHaveAccessibleDescription("Re-cut it first: the song map or sync changed.");
    fireEvent.click(p.getByRole("button", { name: "Re-cut this clip" }));
    await waitFor(() => expect(c.generateEdit).toHaveBeenCalledWith({}));
  });

  it("a cut set by hand left outside the clip is said, with Undo", async () => {
    c.patchShots.mockResolvedValue(clipView(SHOTS, {}, [{ code: "cut_dropped", text: "Cut 1 was set by hand and is now outside the clip. Undo to keep it.", camera_id: null }]));
    renderAt();
    const p = await panel();
    await cutsRow();
    fireEvent.keyDown(await handle("Start"), { key: "ArrowRight" }); // the start a beat later
    expect(await p.findByText("Cut 1 was set by hand and is now outside the clip. Undo to keep it.")).toBeInTheDocument();
  });
});

describe("a clip that can't be shown", () => {
  it("the clip list couldn't be read: the list's notice with Try again, never 'gone'", async () => {
    a.getClips.mockRejectedValueOnce(new ApiError(500, "boom")).mockResolvedValue({ clips: [clip()] });
    renderAt();
    const p = await panel();
    expect(await p.findByText("Couldn't load clips.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Clip not found" })).toBeNull();
    fireEvent.click(p.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Song 1 · Drop 1" })).toBeInTheDocument();
  });

  it("the list is read and the clip isn't in it: gone", async () => {
    a.getClips.mockResolvedValue({ clips: [] });
    c.getEdit.mockRejectedValue(new ApiError(404, "not_found"));
    renderAt();
    expect(await screen.findByRole("heading", { name: "Clip not found" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to clips" })).toHaveAttribute("href", "/p/p1/clips");
    // and nothing of an open clip is left round it: no player, no timeline, no Try again for cuts that can't come
    expect(screen.queryByRole("region", { name: "Timeline" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Play" })).toBeNull();
    expect(screen.queryByText(/Couldn't load your cuts/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
});

describe("the 15 s stop", () => {
  it("a Length button that would make it shorter than 15 s stops and says so", async () => {
    c.getEdit.mockResolvedValue(clipView([shot(406, 421, "c1")]));
    a.getClips.mockResolvedValue({ clips: [clip({ end: 421, seconds: 15, bars: 7.5 })] });
    renderAt();
    const p = await panel();
    await cutsRow();
    fireEvent.keyDown(await handle("End"), { key: "ArrowLeft" }); // the end a beat earlier
    expect(await p.findByText("A Reel is at least 15 s")).toBeInTheDocument();
    await act(async () => {});
    expect(c.patchShots).not.toHaveBeenCalled();
  });
});

describe("review fixes", () => {
  it("a failed first copy says so and Try again copies again", async () => {
    c.getEdit.mockResolvedValue(NO_EDIT);
    c.generateEdit.mockRejectedValueOnce(new ApiError(500, "boom", "the copy broke")).mockResolvedValue(clipView());
    renderAt();
    const p = await panel();
    expect(await p.findByText("Couldn't make this clip's cuts.")).toBeInTheDocument();
    expect(p.getByText("the copy broke")).toBeInTheDocument();
    fireEvent.click(p.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(c.generateEdit).toHaveBeenCalledTimes(2));
    expect(c.generateEdit.mock.calls[1][0]).toEqual({ copy: true });
    await waitFor(() => expect(p.queryByText("Couldn't make this clip's cuts.")).toBeNull());
    for (const r of within(await p.findByRole("radiogroup", { name: "Length in bars" })).getAllByRole("radio")) expect(r).toBeEnabled();
  });

  it("a failed Re-cut says so and Try again re-cuts again", async () => {
    c.getEdit.mockResolvedValue(clipView(SHOTS, { status: "stale" }));
    c.generateEdit.mockRejectedValueOnce(new ApiError(500, "boom")).mockResolvedValue(clipView());
    renderAt();
    const p = await panel();
    fireEvent.click(await p.findByRole("button", { name: "Re-cut this clip" }));
    expect(await p.findByText("Couldn't re-cut this clip.")).toBeInTheDocument();
    fireEvent.click(p.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(c.generateEdit).toHaveBeenCalledTimes(2));
    expect(c.generateEdit.mock.calls[1][0]).toEqual({});
  });

  it("cuts that don't load are said once: in the panel, or on the Cuts row while it is collapsed", async () => {
    c.getEdit.mockRejectedValue(new ApiError(500, "boom"));
    renderAt();
    const p = await panel();
    expect(await p.findByText("Couldn't load this clip's cuts.")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
    expect(screen.queryByText(/Couldn't load your cuts/)).toBeNull();
    fireEvent.click(document.querySelector<HTMLElement>(".ws-side-slot .ws-collapse")!);
    const head = screen.getByTestId("edit-head");
    await waitFor(() => expect(head).toHaveTextContent("Couldn't load your cuts. Try again"));
    c.getEdit.mockResolvedValue(clipView());
    fireEvent.click(within(head).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(head).not.toHaveTextContent("Couldn't load"));
  });

  it("a failed Re-cut is said once: in the panel, not on the Cuts row too", async () => {
    c.getEdit.mockResolvedValue(clipView(SHOTS, { status: "stale" }));
    c.generateEdit.mockRejectedValueOnce(new ApiError(500, "boom"));
    renderAt();
    const p = await panel();
    fireEvent.click(await p.findByRole("button", { name: "Re-cut this clip" }));
    expect(await p.findByText("Couldn't re-cut this clip.")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
    expect(screen.getByTestId("edit-head")).not.toHaveTextContent("Not saved");
  });

  it("with the panel collapsed a failed Re-cut is said on the Cuts row, and its Try again re-cuts", async () => {
    c.getEdit.mockResolvedValue(clipView(SHOTS, { status: "stale" }));
    c.generateEdit.mockRejectedValueOnce(new ApiError(500, "boom")).mockResolvedValue(clipView());
    renderAt();
    const p = await panel();
    fireEvent.click(await p.findByRole("button", { name: "Re-cut this clip" }));
    await p.findByText("Couldn't re-cut this clip.");
    fireEvent.click(document.querySelector<HTMLElement>(".ws-side-slot .ws-collapse")!);
    const head = screen.getByTestId("edit-head");
    await waitFor(() => expect(head).toHaveTextContent("Couldn't make the cuts. Try again"));
    fireEvent.click(within(head).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(c.generateEdit).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(head).not.toHaveTextContent("Try again"));
  });

  it("a change that fails after a failed Re-cut still says Not saved on the Cuts row", async () => {
    c.getEdit.mockResolvedValue(clipView(SHOTS, { status: "stale" }));
    c.generateEdit.mockRejectedValueOnce(new ApiError(500, "boom"));
    c.patchShots.mockRejectedValue(new ApiError(500, "boom", "x"));
    renderAt();
    const p = await panel();
    fireEvent.click(await p.findByRole("button", { name: "Re-cut this clip" }));
    await p.findByText("Couldn't re-cut this clip.");
    key("BracketRight", { key: "]" });
    await waitFor(() => expect(screen.getByTestId("edit-head")).toHaveTextContent("Not saved. Try again"));
  });

  it("the engine's reason for refusing a span is shown and said", async () => {
    c.patchShots.mockRejectedValue(new ApiError(400, "invalid_op", "", "There's no beat there."));
    renderAt();
    const p = await panel();
    await cutsRow();
    key("BracketRight", { key: "]" }); // ] : the end a beat later
    expect(await p.findByText("There's no beat there.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("tl-live")).toHaveTextContent("There's no beat there."));
  });

  it("a span that failed without a reason leaves no note for a later op's refusal", async () => {
    c.patchShots
      .mockRejectedValueOnce(new ApiError(500, "boom", "x"))
      .mockRejectedValueOnce(new ApiError(400, "invalid_op", "", "Can't lock that cut."));
    renderAt();
    const p = await panel();
    await cutsRow();
    key("BracketRight", { key: "]" }); // ] : the end a beat later
    await waitFor(() => expect(c.patchShots).toHaveBeenCalledTimes(1));
    const lane = await screen.findByRole("group", { name: "Cuts" });
    fireEvent.pointerDown(lane, { clientX: 500, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 500, pointerId: 1 });
    key("KeyL", { key: "L", shiftKey: true });
    await waitFor(() => expect(c.patchShots).toHaveBeenCalledTimes(2));
    expect(spanOps()[1][0].op).not.toBe("set_span");
    await act(async () => {});
    expect(p.queryByRole("status")?.textContent ?? "").not.toContain("Can't lock that cut.");
  });

  it("a held [ or ] moves once, not once per repeat", async () => {
    renderAt();
    await cutsRow();
    await handle("End");
    key("BracketRight", { key: "]" });
    key("BracketRight", { key: "]", repeat: true });
    key("BracketRight", { key: "]", repeat: true });
    await waitFor(() => expect(c.patchShots).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(c.patchShots).toHaveBeenCalledTimes(1);
  });

  it("a value from a section type or a song reads as from the whole clip", async () => {
    const own: EditSettings = { ...settings, kind_overrides: { drop: { rate: 4 } } };
    c.getEdit.mockResolvedValue({ ...clipView(), settings: own });
    renderAt();
    const p = await panel();
    fireEvent.click(await p.findByRole("button", { name: /^Cuts/ }));
    const lane = within(await screen.findByRole("group", { name: "Cuts" }));
    fireEvent.click(lane.getAllByRole("button", { name: /^Cut 2, / })[0]);
    const nav = () => within(p.getByRole("navigation", { name: "Editing level" }));
    await waitFor(() => expect(nav().getAllByRole("button")).toHaveLength(3));
    fireEvent.click(nav().getAllByRole("button")[1]); // the drop section
    expect(await p.findByText("Cut every 4 beats · from whole clip")).toBeInTheDocument();
    expect(p.queryByText(/from all drops/)).toBeNull();
    expect(p.getByRole("button", { name: /^Cuts/ })).toHaveTextContent("Every 4 beats");
  });

  it("the framing is read only with a clip open", async () => {
    renderAt("/p/p1/clips");
    await screen.findByRole("region", { name: "Clips" });
    await act(async () => {});
    expect(a.getFraming).not.toHaveBeenCalled();
    cleanupRender();
    renderAt();
    await panel();
    await waitFor(() => expect(a.getFraming).toHaveBeenCalledWith("p1"));
  });

  it("has a Framing section for the camera on screen; ← → on the focused window frame it; F shows the phone buttons", async () => {
    renderAt();
    const p = await panel();
    const framing = within(await p.findByRole("region", { name: "Framing" }));
    expect(framing.getByText("Cam 1")).toBeInTheDocument();
    expect(framing.getByRole("radio", { name: "Fixed" })).toHaveAttribute("aria-checked", "true");
    a.patchFraming.mockResolvedValue({ framing: { c1: { mode: "fixed", x: 0.55 } }, people: {} });
    const win = await screen.findByTestId("vertical-window");
    win.focus();
    fireEvent.keyDown(win, { key: "ArrowRight" });
    await waitFor(() => expect(a.patchFraming).toHaveBeenCalledTimes(1));
    const [pid, body] = a.patchFraming.mock.calls[0] as [string, Record<string, { x: number }>];
    expect(pid).toBe("p1");
    expect(body.c1.x).toBeGreaterThan(0.5);
    // a switch in the View menu, like Possible drops and Beat warnings
    expect(viewIsOn("Phone buttons")).toBe(false);
    key("KeyF", { key: "f" });
    expect(viewIsOn("Phone buttons")).toBe(true);
    toggleView("Phone buttons");
    expect(viewIsOn("Phone buttons")).toBe(false);
  });

  it("a refused framing change snaps back and says so", async () => {
    renderAt();
    const p = await panel();
    const framing = within(await p.findByRole("region", { name: "Framing" }));
    a.patchFraming.mockRejectedValue(new ApiError(409, "refused", "", "Cam 1 is not in this project."));
    fireEvent.keyDown(await screen.findByTestId("vertical-window"), { key: "ArrowRight" });
    expect(await framing.findByRole("alert")).toHaveTextContent("Couldn't change the framing.");
    expect(framing.getByText("Cam 1 is not in this project.")).toBeInTheDocument();
  });

  it("opens with the playhead at the clip's start when it was outside, once: later seeks stand", async () => {
    renderAt();
    await panel();
    const ph = () => Number(screen.getByRole("slider", { name: "Playhead" }).getAttribute("aria-valuenow"));
    await waitFor(() => expect(ph()).toBeCloseTo(406, 2));
    key("End"); // a seek outside the clip after it opened stays where the user put it
    await waitFor(() => expect(ph()).toBeGreaterThan(448));
    expect(ph()).toBeLessThan(455); // the clip's own timeline ends there
    await act(async () => {});
    expect(ph()).toBeGreaterThan(448);
  });

  it("opening a clip with the playhead already inside it leaves the playhead there", async () => {
    renderAt();
    await panel();
    const ph = () => Number(screen.getByRole("slider", { name: "Playhead" }).getAttribute("aria-valuenow"));
    await waitFor(() => expect(ph()).toBeCloseTo(406, 2));
    key("ArrowRight", { key: "ArrowRight", shiftKey: true }); // 5 frames on, still inside the clip
    await waitFor(() => expect(ph()).toBeGreaterThan(406));
    const inside = ph();
    key("Escape");
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(/^\/p\/p1\/clips$/));
    fireEvent.click(await screen.findByRole("button", { name: /^Open Song 1 · Drop 1, / }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/clips/c"));
    await panel();
    await screen.findByTestId("clip-handles");
    expect(ph()).toBeCloseTo(inside, 3);
  });

  it("turns the monitor vertical (Program) while a clip is open, and gives the cameras back after", async () => {
    localStorage.setItem("boothsync:view:p1", "cameras");
    renderAt();
    await panel();
    expect(await screen.findByRole("region", { name: "Program" })).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: /Program|view/i })).toBeNull();
    key("KeyP", { key: "p" });
    expect(screen.getByRole("region", { name: "Program" })).toBeInTheDocument();
    key("Escape");
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(/^\/p\/p1\/clips$/));
    fireEvent.click(screen.getByRole("link", { name: /^Cuts/ }));
    expect(await screen.findByRole("region", { name: "Cameras" })).toBeInTheDocument();
    expect(localStorage.getItem("boothsync:view:p1")).toBe("cameras");
  });
});
