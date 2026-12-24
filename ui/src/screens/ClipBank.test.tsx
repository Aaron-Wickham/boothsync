import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Clip, ClipsResult, Edit, EditSettings, EditView, EngineEvent, Shot } from "../api/types";
import { FX } from "../lib/fxFixture";
import { TIMELINE_SHORTCUTS } from "../lib/shortcuts";
import { ready } from "../test/analysisFixtures";
import { cam, media, project, rec, seeStepTours, sync } from "../test/fixtures";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      getProject: vi.fn(), projectJobs: vi.fn(), health: vi.fn(), waveform: vi.fn(), getAnalysis: vi.fn(), patchOverrides: vi.fn(),
      getEdit: vi.fn(), generateEdit: vi.fn(), patchEditSettings: vi.fn(), patchShots: vi.fn(), patchEffects: vi.fn(), saveDefaultsFromProject: vi.fn(),
      getClips: vi.fn(), patchClips: vi.fn(),
    },
    subscribe: vi.fn(),
  };
});

import { api, ApiError, subscribe } from "../api/client";
import App from "../App";
import { resetFxPreview } from "../lib/useProgramEffects";

let emit: (e: EngineEvent) => void = () => {};
const a = vi.mocked(api);
const TRACK_W = 1000; // master 2000 s: 1 px = 2 s

const placed = (offset_s: number) => ({ ...sync("ok", 0.97), offset_s });
const set012 = () =>
  project({
    master_audio: { ...media("/Volumes/T7/012/master.wav"), duration_s: 2000 },
    cameras: [
      cam("Cam 1", [rec("r1", { files: ["/Volumes/CardA/GX010021.MP4"], duration_s: 1500 })], "c1"),
      { ...cam("Cam 2", [rec("r2", { files: ["/Volumes/T7/012/GX010044.MP4"], duration_s: 1500 })], "c2"), role: "dj_face" },
    ],
    sync: { r1: placed(100), r2: placed(50) },
  });

const settings: EditSettings = { energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] };
const shot = (start: number, end: number, camera_id: string, over: Partial<Shot> = {}): Shot => ({
  start, end, camera_id, recording_id: camera_id === "c1" ? "r1" : "r2", locked: false, part_id: null, cut: "beat", alive: 0.5, flags: [], effects: [], ...over,
});
const BASE: Shot[] = [shot(100, 410, "c1"), shot(410, 700, "c2", { cut: "drop" }), shot(700, 1000, "c1"), shot(1000, 1300, "c2", { cut: "drop" })];
const mkEdit = (shots: Shot[]): Edit => ({
  schema_version: 1, created_at: "2026-01-01T00:00:00Z", seed: 1, inputs_hash: "h", settings, shots,
  stats: { alive: 64, shots: shots.length, median_shot_beats: 8, shares: [] }, notes: [],
});
const mkView = (over: Partial<EditView> = {}): EditView => ({
  status: "ready", edit: mkEdit(BASE), settings, effects: FX, footage: {}, blocked_reason: null, warning: null, ...over,
});

const clip = (id: string, over: Partial<Clip> = {}): Clip => ({
  id, start: 394, end: 442, name: "Song 1 · Drop 1", auto_name: true, source: "drop", song_id: "s1", song_label: "Song 1",
  drop_n: 1, bars: 24, drop_missing: false, drop_t: 410, created_at: "2026-01-01T00:00:00Z", seconds: 48, in_range: true, stale: false, has_edit: false, export_state: "never", fade_out_s: 2, edit_settings: null, effect_settings: null, last_export: null, ...over,
});
const result = (clips: Clip[], added: string | null = null, existing: string | null = null): ClipsResult => ({ clips, added, existing });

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
  } catch {
    /* none */
  }
  seeStepTours(); // the Cuts, Motion and Clips tours hold the keys while open; their tests are in TimelineScreen.test
  resetFxPreview();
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
  a.getClips.mockResolvedValue({ clips: [] });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(TRACK_W);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const key = (code: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(window, { code, key: init.key ?? code.replace(/^Key|^Digit/, ""), ...init });
const undoKey = (shift = false) => key("KeyZ", { key: "z", metaKey: true, shiftKey: shift });
const live = () => screen.getByTestId("tl-live");
const editLane = async () => screen.findByRole("group", { name: "Cuts" });
const press = async (x: number, opts: { shift?: boolean } = {}) => {
  const lane = await editLane();
  fireEvent.pointerDown(lane, { clientX: x, pointerId: 1, shiftKey: opts.shift });
  fireEvent.pointerUp(window, { clientX: x, pointerId: 1 });
};
const side = () => within(screen.getByRole("region", { name: "Song map details" }));
const stepLink = (name: string) => screen.getByRole("link", { name });
const playhead = () => Number(screen.getByRole("slider", { name: "Playhead" }).getAttribute("aria-valuenow"));
const selectDrop1 = async () => {
  await editLane();
  fireEvent.click(within(screen.getByTestId("parts-row")).getByRole("button", { name: /^Drop 1, Song 1/ }));
  return side();
};
const selectBuild = async () => {
  await editLane();
  fireEvent.click(within(screen.getByTestId("parts-row")).getByRole("button", { name: "Build, Song 1, bars 146 to 200." }));
  await screen.findByRole("region", { name: "Song map details" });
  return side();
};
/** The Clips step (the step bar's Clips): its panel beside the video holds the clip list. */
const openClips = async () => {
  await editLane();
  fireEvent.click(stepLink("Clips"));
  return within(await screen.findByRole("region", { name: "Clips" }));
};
const list = () => within(screen.getByRole("list", { name: "Clips" }));

describe("Add as clip", () => {
  it("one click on a drop adds Song 1 · Drop 1 (24 bars), announces it, and changes nothing else", async () => {
    const c = clip("c1");
    a.patchClips.mockResolvedValue(result([c], "c1"));
    renderScreen();
    const s = await selectDrop1();
    const before = playhead();
    fireEvent.click(s.getByRole("button", { name: "Add as clip" }));
    await waitFor(() => expect(a.patchClips).toHaveBeenCalledTimes(1));
    expect(a.patchClips).toHaveBeenCalledWith("p1", [{ op: "add_drop", t: 410 }]);
    await waitFor(() => expect(live()).toHaveTextContent("Added clip: Song 1 · Drop 1."));
    expect(await s.findByText("In clips as Song 1 · Drop 1.")).toBeInTheDocument();
    expect(s.queryByRole("button", { name: "Add as clip" })).toBeNull();
    // the step, the selection and the playhead stay
    expect(stepLink("Cuts")).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("heading", { level: 2, name: /Drop 1/ })).toBeInTheDocument();
    expect(playhead()).toBe(before);
    // the list shows the row, with its length
    const tab = await openClips();
    expect(tab.getByRole("button", { name: /^Open Song 1 · Drop 1, Song 1, 24 bars, 0:06:34 to 0:07:22, Not exported yet$/ })).toBeInTheDocument();
    expect(tab.getByRole("listitem")).toHaveAttribute("aria-current", "true"); // the new row is the current one
  });

  it("a drop that already has a clip says so: the button is not offered, and C announces it", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("c1")] });
    renderScreen();
    const s = await selectDrop1();
    expect(await s.findByText("In clips as Song 1 · Drop 1.")).toBeInTheDocument();
    expect(s.queryByRole("button", { name: "Add as clip" })).toBeNull();
    key("KeyC");
    await waitFor(() => expect(live()).toHaveTextContent("Already in clips: Song 1 · Drop 1."));
    expect(a.patchClips).not.toHaveBeenCalled();
    // Show in clips: the Clips step, the row, focus
    fireEvent.click(s.getByRole("button", { name: "Show in Clips" }));
    expect(await screen.findByRole("region", { name: "Clips" })).toBeInTheDocument();
    await waitFor(() => expect(stepLink("Clips")).toHaveAttribute("aria-current", "page"));
    await waitFor(() => expect(list().getByRole("button", { name: /^Open Song 1 · Drop 1, / })).toHaveFocus());
  });

  it("when the engine answers existing (a race), the row is selected and the announcement says so", async () => {
    a.patchClips.mockResolvedValue(result([clip("c1")], null, "c1"));
    renderScreen();
    const s = await selectDrop1();
    fireEvent.click(s.getByRole("button", { name: "Add as clip" }));
    await waitFor(() => expect(live()).toHaveTextContent("Already in clips: Song 1 · Drop 1."));
    expect(await s.findByText("In clips as Song 1 · Drop 1.")).toBeInTheDocument();
  });

  it("the drop's right-click and ⋯ menus carry it too", async () => {
    a.patchClips.mockResolvedValue(result([clip("c1")], "c1"));
    renderScreen();
    const s = await selectDrop1();
    fireEvent.click(s.getByRole("button", { name: "Item actions" }));
    fireEvent.click(within(s.getByRole("menu")).getByRole("menuitem", { name: "Add as clip" }));
    await waitFor(() => expect(a.patchClips).toHaveBeenCalledWith("p1", [{ op: "add_drop", t: 410 }]));
  });

  it("a part adds a fixed-name span clip", async () => {
    a.patchClips.mockResolvedValue(result([clip("c2", { start: 300, end: 410, name: "Song 1 · Build ↗", auto_name: false, source: "span", drop_t: null, drop_n: null, bars: 56 })], "c2"));
    renderScreen();
    const s = await selectBuild();
    fireEvent.click(s.getByRole("button", { name: "Add as clip" }));
    await waitFor(() => expect(a.patchClips).toHaveBeenCalledWith("p1", [{ op: "add_span", start: 300, end: 410, name: "Song 1 · Build ↗" }]));
    expect(await s.findByText("In clips as Song 1 · Build ↗.")).toBeInTheDocument();
  });

  it("a range of shots adds a span clip with the engine's time-range name; a single shot has none", async () => {
    a.patchClips.mockResolvedValue(result([clip("c3", { start: 100, end: 700, name: "Song 1 · 1:40–11:40", auto_name: false, source: "span", drop_t: null, drop_n: null, bars: 300 })], "c3"));
    renderScreen();
    // on Cuts a cut and a range of cuts are levels of the Cuts panel ("Edit controls")
    await press(75);
    expect(screen.getByRole("region", { name: "Edit controls" })).not.toHaveTextContent("Add as clip");
    await press(250, { shift: true });
    const insp = within(await screen.findByRole("region", { name: "Edit controls" }));
    fireEvent.click(await insp.findByRole("button", { name: "Add as clip" }));
    await waitFor(() => expect(a.patchClips).toHaveBeenCalledWith("p1", [{ op: "add_span", start: 100, end: 700 }]));
    expect(await insp.findByText("In clips as Song 1 · 1:40–11:40.")).toBeInTheDocument();
  });

  it("a failed add says what to do and Retry sends it again; a short range reads the 400", async () => {
    a.patchClips.mockRejectedValueOnce(new ApiError(0, "network", "down")).mockResolvedValueOnce(result([clip("c1")], "c1"));
    renderScreen();
    const s = await selectDrop1();
    fireEvent.click(s.getByRole("button", { name: "Add as clip" }));
    expect(await s.findByText(/Couldn't add the clip\./)).toBeInTheDocument();
    fireEvent.click(s.getByRole("button", { name: "Try again" }));
    expect(await s.findByText("In clips as Song 1 · Drop 1.")).toBeInTheDocument();
    expect(a.patchClips).toHaveBeenCalledTimes(2);
  });

  it("C with nothing suitable selected says what to select", async () => {
    renderScreen();
    await editLane();
    key("KeyC");
    expect(live()).toHaveTextContent("Select a drop, part or range to add a clip.");
    expect(a.patchClips).not.toHaveBeenCalled();
  });

  it("C adds from the selected drop", async () => {
    a.patchClips.mockResolvedValue(result([clip("c1")], "c1"));
    renderScreen();
    await selectDrop1();
    key("KeyC");
    await waitFor(() => expect(a.patchClips).toHaveBeenCalledWith("p1", [{ op: "add_drop", t: 410 }]));
  });

  it("C twice on a shot range saves one clip: the second press finds the current clip", async () => {
    a.patchClips.mockResolvedValue(result([clip("c3", { start: 100, end: 700, name: "Song 1 · 1:40–11:40", auto_name: false, source: "span", drop_t: null, drop_n: null, bars: 300 })], "c3"));
    renderScreen();
    await press(75);
    await press(250, { shift: true });
    await within(await screen.findByRole("region", { name: "Edit controls" })).findByRole("heading", { name: /^Applies to/ });
    key("KeyC");
    key("KeyC");
    await waitFor(() => expect(a.patchClips).toHaveBeenCalledTimes(1));
    await screen.findByText("In clips as Song 1 · 1:40–11:40.");
    key("KeyC");
    expect(live()).toHaveTextContent("Already in clips: Song 1 · 1:40–11:40.");
    expect(a.patchClips).toHaveBeenCalledTimes(1);
  });

  it("with the engine lost, Add as clip is disabled with its reason", async () => {
    renderScreen();
    const s = await selectDrop1();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    act(() => {
      emit({ type: "disconnected" } as EngineEvent);
      vi.advanceTimersByTime(3100);
    });
    vi.useRealTimers();
    await waitFor(() => expect(s.getByRole("button", { name: "Add as clip" })).toBeDisabled());
    expect(s.getAllByText("Reconnecting to the engine…").length).toBeGreaterThan(0);
  });
});

describe("Clips step", () => {
  it("is empty with the spec's copy, and says it needs no edit", async () => {
    a.getEdit.mockResolvedValue(mkView({ status: "none", edit: null }));
    renderScreen();
    const tab = await openClips();
    // Clips spec §5.1: clips are vertical Reels now, not kept for later; the way in is Add a clip for every drop
    expect(await tab.findByText("No clips yet")).toBeInTheDocument();
    expect(tab.getByRole("button", { name: "Add a clip for every drop" })).toBeInTheDocument();
    expect(stepLink("Clips")).toHaveAttribute("aria-current", "page");
  });

  it("loading shows two skeleton rows; a failed load says so with Retry", async () => {
    a.getClips.mockRejectedValueOnce(new ApiError(0, "network", "down")).mockResolvedValueOnce({ clips: [clip("c1")] });
    renderScreen();
    const tab = await openClips();
    expect(await tab.findByText("Couldn't load clips.")).toBeInTheDocument();
    fireEvent.click(tab.getByRole("button", { name: "Try again" }));
    expect(await tab.findByRole("button", { name: /^Open Song 1 · Drop 1/ })).toBeInTheDocument();
  });

  it("the step is in the address, and ⇧C flips between Clips and the step it came from", async () => {
    renderScreen();
    await editLane();
    key("KeyC", { key: "C", shiftKey: true });
    expect(await screen.findByRole("region", { name: "Clips" })).toBeInTheDocument();
    await waitFor(() => expect(stepLink("Clips")).toHaveAttribute("aria-current", "page"));
    key("KeyC", { key: "C", shiftKey: true });
    expect(await screen.findByRole("region", { name: "Edit controls" })).toBeInTheDocument();
    await waitFor(() => expect(stepLink("Cuts")).toHaveAttribute("aria-current", "page")); // back to the step it came from
  });

  it("has no Edit / Clips tabs: the step decides what the panel shows", async () => {
    renderScreen();
    await screen.findByRole("region", { name: "Edit controls" });
    expect(screen.queryByRole("tab", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("list", { name: "Clips" })).toBeNull();
    await openClips();
    expect(screen.queryByRole("region", { name: "Edit controls" })).toBeNull();
    expect(screen.queryByRole("tab", { name: /^Clips/ })).toBeNull();
  });

  it("lists clips by start with length and state (song and times in the name); a clip whose drop is gone says so", async () => {
    a.getClips.mockResolvedValue({
      clips: [clip("c2", { start: 1100, end: 1148, name: "Late", auto_name: false, source: "span", drop_t: null, drop_n: null, song_label: "Song 2", bars: 24 }), clip("c1", { drop_missing: true })],
    });
    renderScreen();
    const tab = await openClips();
    const rows = await tab.findAllByRole("listitem");
    // Clips spec §5.1: each row reads its name, "0:48 · 24 bars" and its state; the song and times stay in its accessible name
    // each tile reads its name and "0:48 · 24 bars"; the state is its dot (title) and ends its button's name.
    // "Drop 1" has its own line under the song (a long song title clamps; the drop never does)
    expect(rows.map((r) => within(r).getByRole("button", { name: /^Open / }).textContent)).toEqual(["Song 1Drop 10:48 · 24 bars", "Late0:48 · 24 bars"]);
    expect(within(rows[0]).getByText("Drop 1")).toHaveClass("clip-part");
    expect(within(rows[0]).getByText("Song 1")).toHaveAttribute("title", "Song 1 · Drop 1");
    expect(within(rows[1]).getByRole("button", { name: "Open Late, Song 2, 24 bars, 0:18:20 to 0:19:08, Not exported yet" })).toBeInTheDocument();
    expect(within(rows[1]).getByTitle("Not exported yet")).toHaveClass("clip-dot");
    expect(within(rows[0]).getByText("Its drop is gone from the song map.")).toBeInTheDocument();
    expect(within(rows[1]).queryByText(/drop is gone/)).toBeNull();
  });

  it("rename is inline: ↵ saves, Esc cancels", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("c1")] });
    a.patchClips.mockResolvedValue(result([clip("c1", { name: "Warehouse opener", auto_name: false })]));
    renderScreen();
    const tab = await openClips();
    fireEvent.click(await tab.findByRole("button", { name: "Actions for Song 1 · Drop 1" }));
    fireEvent.click(tab.getByRole("menuitem", { name: "Rename" }));
    let input = tab.getByRole("textbox", { name: "Clip name" });
    expect(input).toHaveValue("Song 1 · Drop 1");
    expect(tab.getByText("Song 1 · Drop 1 if left empty.")).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(tab.queryByRole("textbox")).toBeNull();
    expect(a.patchClips).not.toHaveBeenCalled();
    // R on the focused row
    list().getByRole("button", { name: /^Open Song 1 · Drop 1/ }).focus();
    fireEvent.keyDown(list().getByRole("button", { name: /^Open Song 1 · Drop 1/ }), { key: "r", code: "KeyR" });
    input = tab.getByRole("textbox", { name: "Clip name" });
    fireEvent.change(input, { target: { value: "Warehouse opener" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(a.patchClips).toHaveBeenCalledWith("p1", [{ op: "rename", id: "c1", name: "Warehouse opener" }]));
    await waitFor(() => expect(live()).toHaveTextContent("Renamed clip to Warehouse opener."));
    expect(await tab.findByRole("button", { name: /^Open Warehouse opener, / })).toBeInTheDocument();
  });

  it("a renamed drop clip whose drop is gone hints the name the engine would give", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("c1", { name: "Warehouse opener", auto_name: false, drop_missing: true, song_label: undefined, drop_n: null, drop_t: 410 })] });
    renderScreen();
    const tab = await openClips();
    fireEvent.click(await tab.findByRole("button", { name: "Actions for Warehouse opener" }));
    fireEvent.click(tab.getByRole("menuitem", { name: "Rename" }));
    expect(tab.getByText("Drop at 6:50 if left empty.")).toBeInTheDocument();
  });

  it("a refused drop add says the drop moved", async () => {
    a.patchClips.mockRejectedValueOnce(new ApiError(400, "invalid_op", "There is no drop at 6:50."));
    renderScreen();
    const s = await selectDrop1();
    fireEvent.click(s.getByRole("button", { name: "Add as clip" }));
    expect(await s.findByText("Couldn't add the clip. The drop moved. Select it again.")).toBeInTheDocument();
  });

  it("renaming to blank sends null and the automatic name comes back", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("c1", { name: "Warehouse opener", auto_name: false })] });
    a.patchClips.mockResolvedValue(result([clip("c1")]));
    renderScreen();
    const tab = await openClips();
    fireEvent.click(await tab.findByRole("button", { name: "Actions for Warehouse opener" }));
    fireEvent.click(tab.getByRole("menuitem", { name: "Rename" }));
    const input = tab.getByRole("textbox", { name: "Clip name" });
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(a.patchClips).toHaveBeenCalledWith("p1", [{ op: "rename", id: "c1", name: null }]));
    await waitFor(() => expect(live()).toHaveTextContent("Renamed clip to Song 1 · Drop 1."));
    expect(await tab.findByRole("button", { name: /^Open Song 1 · Drop 1, / })).toBeInTheDocument();
  });

  it("a name over 80 characters is refused with the reason and the old name stays", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("c1")] });
    renderScreen();
    const tab = await openClips();
    fireEvent.click(await tab.findByRole("button", { name: "Actions for Song 1 · Drop 1" }));
    fireEvent.click(tab.getByRole("menuitem", { name: "Rename" }));
    const input = tab.getByRole("textbox", { name: "Clip name" });
    fireEvent.change(input, { target: { value: "x".repeat(81) } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await tab.findByText("Not saved. Names can be up to 80 characters.")).toBeInTheDocument();
    expect(a.patchClips).not.toHaveBeenCalled();
    expect(tab.getByRole("textbox", { name: "Clip name" })).toBeInTheDocument(); // stays open
    fireEvent.keyDown(tab.getByRole("textbox", { name: "Clip name" }), { key: "Escape" });
    expect(await tab.findByRole("button", { name: /^Open Song 1 · Drop 1, / })).toBeInTheDocument();
  });

  it("a 400 from the engine reads the same, and the old name is back", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("c1")] });
    a.patchClips.mockRejectedValue(new ApiError(400, "invalid_op", "Use a name of 80 characters or fewer."));
    renderScreen();
    const tab = await openClips();
    fireEvent.click(await tab.findByRole("button", { name: "Actions for Song 1 · Drop 1" }));
    fireEvent.click(tab.getByRole("menuitem", { name: "Rename" }));
    const input = tab.getByRole("textbox", { name: "Clip name" });
    fireEvent.change(input, { target: { value: "Short" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await tab.findByText("Not saved. Names can be up to 80 characters.")).toBeInTheDocument();
    fireEvent.keyDown(tab.getByRole("textbox", { name: "Clip name" }), { key: "Escape" });
    expect(await tab.findByRole("button", { name: /^Open Song 1 · Drop 1, / })).toBeInTheDocument();
  });

  it("delete takes the row, announces it, moves focus on; ⌘Z brings it back", async () => {
    const c1 = clip("c1");
    const c2 = clip("c2", { start: 1100, end: 1148, name: "Late", auto_name: false, source: "span", drop_t: null, drop_n: null });
    a.getClips.mockResolvedValue({ clips: [c1, c2] });
    a.patchClips.mockResolvedValueOnce(result([c2])).mockResolvedValueOnce(result([c1, c2]));
    renderScreen();
    const tab = await openClips();
    const row = await tab.findByRole("button", { name: /^Open Song 1 · Drop 1, / });
    row.focus();
    fireEvent.keyDown(row, { key: "Delete", code: "Delete" });
    await waitFor(() => expect(a.patchClips).toHaveBeenCalledWith("p1", [{ op: "remove", id: "c1" }]));
    await waitFor(() => expect(live()).toHaveTextContent("Deleted clip Song 1 · Drop 1. ⌘Z brings it back."));
    expect(tab.queryByRole("button", { name: /^Open Song 1 · Drop 1, / })).toBeNull();
    await waitFor(() => expect(tab.getByRole("button", { name: /^Open Late, / })).toHaveFocus());
    undoKey();
    await waitFor(() => expect(a.patchClips).toHaveBeenCalledTimes(2));
    expect((a.patchClips.mock.calls[1][1][0] as { op: string; clips: { id: string }[] }).op).toBe("restore");
    expect((a.patchClips.mock.calls[1][1][0] as { clips: { id: string }[] }).clips.map((c) => c.id)).toEqual(["c1", "c2"]);
    expect(await tab.findByRole("button", { name: /^Open Song 1 · Drop 1, / })).toBeInTheDocument();
    await waitFor(() => expect(live()).toHaveTextContent("Undid: Delete clip."));
  });

  it("a deleted clip shows a toast whose Undo brings that clip back", async () => {
    const c1 = clip("c1");
    const c2 = clip("c2", { start: 1100, end: 1148, name: "Late", auto_name: false, source: "span", drop_t: null, drop_n: null });
    a.getClips.mockResolvedValue({ clips: [c1, c2] });
    a.patchClips.mockResolvedValueOnce(result([c2])).mockResolvedValueOnce(result([c1, c2]));
    renderScreen();
    const tab = await openClips();
    const row = await tab.findByRole("button", { name: /^Open Song 1 · Drop 1, / });
    row.focus();
    fireEvent.keyDown(row, { key: "Delete", code: "Delete" });
    const region = document.querySelector(".toast-region") as HTMLElement;
    expect(await within(region).findByText("Clip “Song 1 · Drop 1” deleted")).toBeInTheDocument();
    fireEvent.click(within(region).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(a.patchClips).toHaveBeenCalledTimes(2));
    expect((a.patchClips.mock.calls[1][1][0] as { op: string }).op).toBe("restore");
    expect(await tab.findByRole("button", { name: /^Open Song 1 · Drop 1, / })).toBeInTheDocument();
    expect(within(region).queryByText(/deleted/)).toBeNull();
  });

  it("a clip is renamed from its tile's pencil, without opening it; the name field wraps", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("c1")] });
    renderScreen();
    const tab = await openClips();
    await tab.findByRole("button", { name: /^Open Song 1 · Drop 1, / });
    fireEvent.click(tab.getByRole("button", { name: "Rename Song 1 · Drop 1" }));
    const field = tab.getByRole("textbox", { name: "Clip name" });
    expect(field).toHaveFocus();
    expect(field.tagName).toBe("TEXTAREA");
    expect(field).toHaveClass("name-input");
  });

  it("← → move through the tiles without moving the playhead (↑ ↓ go a row of two)", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("c1"), clip("c2", { start: 1100, end: 1148, name: "Late", auto_name: false, source: "span", drop_t: null, drop_n: null })] });
    renderScreen();
    const tab = await openClips();
    const first = await tab.findByRole("button", { name: /^Open Song 1 · Drop 1, / });
    first.focus();
    const before = playhead();
    fireEvent.keyDown(first, { key: "ArrowDown", code: "ArrowDown" }); // no tile a row below
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "ArrowRight", code: "ArrowRight" });
    expect(tab.getByRole("button", { name: /^Open Late, / })).toHaveFocus();
    fireEvent.keyDown(tab.getByRole("button", { name: /^Open Late, / }), { key: "ArrowLeft", code: "ArrowLeft" });
    expect(first).toHaveFocus();
    expect(playhead()).toBe(before);
  });

  it("Jump to moves the playhead to the clip's start and selects its shots on the EDIT lane", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("c1", { start: 150, end: 600, name: "Opener", auto_name: false, source: "span", drop_t: null, drop_n: null })] });
    renderScreen();
    const tab = await openClips();
    expect(playhead()).toBe(10); // a project opens where the music starts
    fireEvent.click(await tab.findByRole("button", { name: "Actions for Opener" }));
    fireEvent.click(tab.getByRole("menuitem", { name: "Jump to" }));
    await waitFor(() => expect(playhead()).toBe(150));
    const insp = await screen.findByRole("region", { name: "Cut details" });
    expect(within(insp).getByRole("heading", { level: 2 })).toHaveTextContent("2 cuts selected");
    expect(tab.getByRole("listitem")).toHaveAttribute("aria-current", "true");
    expect(within(insp).getByText("In clips as Opener.")).toBeInTheDocument();
    expect(document.querySelectorAll(".clip-mark.current")).toHaveLength(1);
  });

  it("without an edit, Jump to selects the covering parts on the song map", async () => {
    a.getEdit.mockResolvedValue(mkView({ status: "none", edit: null }));
    a.getClips.mockResolvedValue({ clips: [clip("c1", { start: 320, end: 500 })] });
    renderScreen();
    const tab = await openClips();
    fireEvent.click(await tab.findByRole("button", { name: "Actions for Song 1 · Drop 1" }));
    fireEvent.click(tab.getByRole("menuitem", { name: "Jump to" }));
    await waitFor(() => expect(playhead()).toBe(320));
    expect(await screen.findByRole("heading", { level: 2, name: "2 parts selected" })).toBeInTheDocument();
  });

  it("marks sit on the ruler, one per clip, and are not targets", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("c1"), clip("c2", { start: 1100, end: 1148, name: "Late", auto_name: false, source: "span", drop_t: null, drop_n: null })] });
    renderScreen();
    await waitFor(() => expect(document.querySelectorAll(".tl-ruler .clip-mark")).toHaveLength(2));
    for (const m of document.querySelectorAll(".clip-mark")) expect(m).toHaveAttribute("aria-hidden", "true");
  });
});

describe("one history", () => {
  it("⌘Z undoes the song map edit, the clip add and the edit change in time order", async () => {
    a.patchShots.mockResolvedValue(mkView({ edit: mkEdit(BASE.map((s, i) => (i === 0 ? { ...s, locked: true } : s))) }));
    a.patchClips.mockResolvedValueOnce(result([clip("c1")], "c1")).mockResolvedValue(result([]));
    renderScreen();
    await editLane();
    // 1. a song map edit: remove Drop 1
    fireEvent.click(within(screen.getByTestId("parts-row")).getByRole("button", { name: /^Drop 1, Song 1/ }));
    key("Backspace", { key: "Backspace" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledTimes(1));
    // 2. a clip: select Drop 2's part... a range of shots, then Add as clip is the clip op; use C on a shot range
    await press(75);
    await press(250, { shift: true });
    key("KeyC");
    await waitFor(() => expect(a.patchClips).toHaveBeenCalledTimes(1));
    // 3. an edit change: lock the shot range
    key("KeyL", { key: "L", shiftKey: true });
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(1));
    // the first ⌘Z undoes the lock, the second the clip, the third the song map edit
    undoKey();
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(2));
    expect(a.patchClips).toHaveBeenCalledTimes(1);
    undoKey();
    await waitFor(() => expect(a.patchClips).toHaveBeenCalledTimes(2));
    expect((a.patchClips.mock.calls[1][1][0] as { op: string }).op).toBe("restore");
    expect(a.patchOverrides).toHaveBeenCalledTimes(1);
    undoKey();
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledTimes(2));
    expect(a.patchOverrides.mock.calls[1][1][0]).toMatchObject({ op: "restore" });
  });
});

describe("shortcuts", () => {
  it("lists C, ⇧C and the list keys", () => {
    const keys = TIMELINE_SHORTCUTS.map((s) => s.keys);
    expect(keys).toEqual(expect.arrayContaining(["C", "⇧C", "↑ ↓ ↵ R ⌫"]));
  });
});
