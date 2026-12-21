import { act, cleanup as cleanupRender, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Clip, Edit, EditNote, EditSettings, EditView, Shot, ShotOp } from "../api/types";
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
    expect(await p.findByRole("heading", { name: "Song 1 · Drop 1" })).toBeInTheDocument();
    expect(await p.findByText("0:42 · 21 bars")).toBeInTheDocument();
    expect(a.clipEdit).toHaveBeenCalledWith("p1", "c");
    expect(await screen.findByText("This clip’s cuts")).toBeInTheDocument();
    expect(screen.getByText("This clip’s Motion")).toBeInTheDocument();
    expect(within(await screen.findByTestId("clip-handles")).getByText("Drop at 0:04")).toBeInTheDocument();
    expect(await screen.findByText("End · 0:42 · 21 bars")).toBeInTheDocument();
    // the clip panel's one accent is Export this clip
    expect(p.queryAllByRole("button").filter((b) => b.classList.contains("primary")).map((b) => b.textContent)).toEqual(["Export this clip"]);
  });

  it("the clip is renamed in its own panel: the pencil beside its name opens the field, ↵ saves", async () => {
    a.patchClips.mockResolvedValue({ clips: [{ ...clip(), name: "Big one", auto_name: false }], added: [], existing: null } as never);
    renderAt();
    const p = await panel();
    await p.findByRole("heading", { name: "Song 1 · Drop 1" });
    fireEvent.click(p.getByRole("button", { name: "Rename this clip" }));
    const field = p.getByRole("textbox", { name: "Clip name" });
    expect(field).toHaveFocus();
    fireEvent.change(field, { target: { value: "Big one" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(a.patchClips).toHaveBeenCalledWith("p1", [expect.objectContaining({ op: "rename", id: "c", name: "Big one" })]));
    await waitFor(() => expect(p.queryByRole("textbox", { name: "Clip name" })).toBeNull());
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
    await screen.findByText("This clip’s cuts");
    fireEvent.keyDown(end, { key: "ArrowRight" });
    await waitFor(() => expect(spanOps()).toEqual([[{ op: "set_span", start: 406, end: 448.5 }]]));
    expect(await screen.findByText("0:42 · 21.25 bars")).toBeInTheDocument();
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
    await screen.findByText("This clip’s cuts");
    const g = within(await p.findByRole("radiogroup", { name: "Length in bars" }));
    expect(g.getAllByRole("radio").map((r) => r.textContent)).toEqual(["8", "12", "16", "21", "24"]);
    expect(g.getByRole("radio", { name: "21" })).toHaveAttribute("aria-checked", "true");
    expect(p.queryByRole("button", { name: /1 (bar|beat) (earlier|later)/ })).toBeNull();
    fireEvent.click(g.getByRole("radio", { name: "24" }));
    await waitFor(() => expect(spanOps()[0]).toEqual([{ op: "set_span", start: 406, end: 454 }]));
    expect(await p.findByText("0:48 · 24 bars")).toBeInTheDocument();
  });

  it("[ and ] move the start and end handle a beat, ⇧ a bar", async () => {
    renderAt();
    await screen.findByText("This clip’s cuts");
    await handle("End");
    key("BracketLeft", { key: "[" });
    await waitFor(() => expect(spanOps()[0]).toEqual([{ op: "set_span", start: 405.5, end: 448 }]));
    key("BracketRight", { key: "}", shiftKey: true });
    await waitFor(() => expect(spanOps()[1]).toEqual([{ op: "set_span", start: 405.5, end: 450 }]));
  });

  it("undo after a length change puts the span and the cuts back", async () => {
    renderAt();
    const p = await panel();
    await screen.findByText("This clip’s cuts");
    key("BracketRight", { key: "}", shiftKey: true }); // ⇧] : the end a bar later
    expect(await p.findByText("0:44 · 22 bars")).toBeInTheDocument();
    key("KeyZ", { key: "z", metaKey: true });
    await waitFor(() => expect(spanOps()).toHaveLength(2));
    const [restore] = spanOps()[1];
    expect(restore.op).toBe("restore");
    expect(restore.op === "restore" && restore.edit.shots).toEqual(SHOTS);
    expect(await p.findByText("0:42 · 21 bars")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("tl-live")).toHaveTextContent("Undid: Change the clip's length."));
  });

  it("a clip's change is still one ⌘Z away after the clip closes, sent through that clip's own routes", async () => {
    renderAt();
    const p = await panel();
    await screen.findByText("This clip’s cuts");
    key("BracketRight", { key: "}", shiftKey: true }); // ⇧] : the end a bar later
    expect(await p.findByText("0:44 · 22 bars")).toBeInTheDocument();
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
    await screen.findByText("This clip’s cuts");
    key("BracketRight", { key: "}", shiftKey: true }); // ⇧] : the end a bar later
    expect(await p.findByText("0:44 · 22 bars")).toBeInTheDocument();
    c.getEdit.mockReturnValue(c.patchShots.mock.results[0].value);
    key("Escape");
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(/^\/p\/p1\/clips$/));
    fireEvent.click(await screen.findByRole("button", { name: /^Open Song 1 · Drop 1, / }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(/^\/p\/p1\/clips\/c$/));
    const back = await panel();
    expect(await back.findByText("0:44 · 22 bars")).toBeInTheDocument();
    key("KeyZ", { key: "z", metaKey: true });
    await waitFor(() => expect(spanOps()).toHaveLength(2));
    expect(spanOps()[1][0].op).toBe("restore");
    await waitFor(() => expect(screen.getByTestId("tl-live")).toHaveTextContent("Undid: Change the clip's length."));
  });

  it("a clip op does not ask for the set's edit again or change it", async () => {
    renderAt();
    await panel();
    await screen.findByText("This clip’s cuts");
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
    const toggle = await p.findByRole("button", { name: /^Cuts ›/ });
    expect(toggle.textContent).toMatch(/^Cuts › every \d+ beats/); // a gap between the heading and its summary
    expect(p.getByRole("button", { name: /^Motion ›/ }).textContent).toMatch(/^Motion › (Off|Low|Medium|High|Strength)/);
    expect(toggle).toHaveTextContent("every 8 beats · Normal · from whole clip");
    fireEvent.click(toggle);
    const crumbs = () => within(p.getByRole("navigation", { name: "Editing level" })).getAllByRole("button").map((b) => b.textContent);
    expect(crumbs()).toEqual(["Whole clip"]);
    expect(p.queryByText("Section types")).toBeNull();
    expect(p.queryByText(/How often it cuts/)).toBeNull(); // no help line: the Energy choices say it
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
    await screen.findByText("This clip’s cuts");
    key("Escape");
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(/^\/p\/p1\/clips$/));
  });

  it("a stale clip offers Re-cut this clip, which makes it again keeping its locks", async () => {
    c.getEdit.mockResolvedValue(clipView(SHOTS, { status: "stale" }));
    c.generateEdit.mockResolvedValue(clipView());
    renderAt();
    const p = await panel();
    // said once, beside Re-cut this clip; Export this clip waits for it and points at those words
    expect(await p.findAllByText("Re-cut it first: something in it changed.")).toHaveLength(1);
    const go = p.getByRole("button", { name: "Export this clip" });
    expect(go).toBeDisabled();
    expect(go).toHaveAccessibleDescription("Re-cut it first: something in it changed.");
    fireEvent.click(p.getByRole("button", { name: "Re-cut this clip" }));
    await waitFor(() => expect(c.generateEdit).toHaveBeenCalledWith({}));
  });

  it("a cut set by hand left outside the clip is said, with Undo", async () => {
    c.patchShots.mockResolvedValue(clipView(SHOTS, {}, [{ code: "cut_dropped", text: "Cut 1 was set by hand and is now outside the clip. Undo to keep it.", camera_id: null }]));
    renderAt();
    const p = await panel();
    await screen.findByText("This clip’s cuts");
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
    expect(p.queryByText(/This clip is gone/)).toBeNull();
    fireEvent.click(p.getByRole("button", { name: "Try again" }));
    expect(await p.findByRole("heading", { name: "Song 1 · Drop 1" })).toBeInTheDocument();
  });

  it("the list is read and the clip isn't in it: gone", async () => {
    a.getClips.mockResolvedValue({ clips: [] });
    renderAt();
    const p = await panel();
    expect(await p.findByText("This clip is gone. It may have been deleted.")).toBeInTheDocument();
  });
});

describe("the 15 s stop", () => {
  it("a Length button that would make it shorter than 15 s stops and says so", async () => {
    c.getEdit.mockResolvedValue(clipView([shot(406, 421, "c1")]));
    a.getClips.mockResolvedValue({ clips: [clip({ end: 421, seconds: 15, bars: 7.5 })] });
    renderAt();
    const p = await panel();
    await screen.findByText("This clip’s cuts");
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

  it("the engine's reason for refusing a span is shown and said", async () => {
    c.patchShots.mockRejectedValue(new ApiError(400, "invalid_op", "", "There's no beat there."));
    renderAt();
    const p = await panel();
    await screen.findByText("This clip’s cuts");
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
    await screen.findByText("This clip’s cuts");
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
    await screen.findByText("This clip’s cuts");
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
    fireEvent.click(await p.findByRole("button", { name: /^Cuts ›/ }));
    const lane = within(await screen.findByRole("group", { name: "Cuts" }));
    fireEvent.click(lane.getAllByRole("button", { name: /^Cut 2, / })[0]);
    const nav = () => within(p.getByRole("navigation", { name: "Editing level" }));
    await waitFor(() => expect(nav().getAllByRole("button")).toHaveLength(3));
    fireEvent.click(nav().getAllByRole("button")[1]); // the drop section
    expect(await p.findByText("Cut every 4 beats · from whole clip")).toBeInTheDocument();
    expect(p.queryByText(/from all drops/)).toBeNull();
    expect(p.getByRole("button", { name: /^Cuts ⌄/ })).toHaveTextContent("every 4 beats · Normal · from whole clip");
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
    const framing = within(await p.findByRole("group", { name: "Framing" }));
    expect(framing.getByText("Cam 1")).toBeInTheDocument();
    expect(framing.queryByRole("button", { name: /Move the window/ })).toBeNull();
    expect(framing.getByRole("radio", { name: "Fixed" })).toHaveAttribute("aria-checked", "true");
    a.patchFraming.mockResolvedValue({ framing: { c1: { mode: "fixed", x: 0.55 } }, people: {} });
    const win = await screen.findByTestId("vertical-window");
    win.focus();
    fireEvent.keyDown(win, { key: "ArrowRight" });
    await waitFor(() => expect(a.patchFraming).toHaveBeenCalledTimes(1));
    const [pid, body] = a.patchFraming.mock.calls[0] as [string, Record<string, { x: number }>];
    expect(pid).toBe("p1");
    expect(body.c1.x).toBeGreaterThan(0.5);
    // a chip toggle, like Suggestions and Beat warnings (not a native checkbox)
    const chip = screen.getByRole("button", { name: "Show phone buttons" });
    expect(chip).toHaveClass("chip-toggle");
    expect(chip).toHaveAttribute("aria-pressed", "false");
    expect(chip).toHaveTextContent("Phone buttons");
    key("KeyF", { key: "f" });
    expect(chip).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(chip);
    expect(chip).toHaveAttribute("aria-pressed", "false");
  });

  it("a refused framing change snaps back and says so", async () => {
    renderAt();
    const p = await panel();
    const framing = within(await p.findByRole("group", { name: "Framing" }));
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
    expect(screen.queryByText(/^Outside the edit/)).toBeNull();
    key("End"); // a seek outside the clip after it opened stays where the user put it
    await waitFor(() => expect(ph()).toBeGreaterThan(448));
    await act(async () => {});
    expect(ph()).toBeGreaterThan(448);
  });

  it("opening a clip with the playhead already inside it leaves the playhead there", async () => {
    renderAt();
    await panel();
    const ph = () => Number(screen.getByRole("slider", { name: "Playhead" }).getAttribute("aria-valuenow"));
    await waitFor(() => expect(ph()).toBeCloseTo(406, 2));
    key("Escape");
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(/^\/p\/p1\/clips$/));
    key("ArrowRight", { key: "ArrowRight", shiftKey: true }); // 5 frames on, still inside the clip
    await waitFor(() => expect(ph()).toBeGreaterThan(406));
    const inside = ph();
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
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/clips"));
    expect(await screen.findByRole("region", { name: "Cameras" })).toBeInTheDocument();
    expect(localStorage.getItem("boothsync:view:p1")).toBe("cameras");
  });
});
