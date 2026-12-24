import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Clip, ClipsResult, Edit, EditSettings, EditView, Shot } from "../api/types";
import { FX } from "../lib/fxFixture";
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
      getClips: vi.fn(), patchClips: vi.fn(), exportClips: vi.fn(), revealExport: vi.fn(),
    },
    subscribe: vi.fn(() => () => {}),
  };
});

import { api, ApiError } from "../api/client";
import App from "../App";
import { resetFxPreview } from "../lib/useProgramEffects";

const a = vi.mocked(api);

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
const shot = (start: number, end: number, camera_id: string): Shot => ({
  start, end, camera_id, recording_id: camera_id === "c1" ? "r1" : "r2", locked: false, part_id: null, cut: "beat", alive: 0.5, flags: [], effects: [],
});
const mkEdit = (shots: Shot[]): Edit => ({
  schema_version: 1, created_at: "2026-01-01T00:00:00Z", seed: 1, inputs_hash: "h", settings, shots,
  stats: { alive: 64, shots: shots.length, median_shot_beats: 8, shares: [] }, notes: [],
});
const mkView = (): EditView => ({
  status: "ready", edit: mkEdit([shot(100, 410, "c1"), shot(410, 700, "c2"), shot(700, 1300, "c1")]), settings, effects: FX, footage: {}, blocked_reason: null, warning: null,
});

const clip = (id: string, start: number, over: Partial<Clip> = {}): Clip => ({
  id, start, end: start + 42, name: `Clip ${id}`, auto_name: false, source: "span", song_id: "s1", song_label: "Song 1",
  drop_n: null, bars: 24, drop_missing: false, drop_t: null, created_at: "2026-01-01T00:00:00Z", seconds: 42, in_range: true, stale: false,
  has_edit: false, export_state: "never", fade_out_s: 2, edit_settings: null, effect_settings: null, last_export: null, ...over,
});
const exported = (over: Partial<Clip> = {}): Partial<Clip> => ({
  export_state: "current", last_export: { path: "/x/exports/SET 012 · Clips 2026-11-18 2140.xml", at: "2026-11-18T21:40:00Z", fingerprint: "f" }, ...over,
});
const result = (clips: Clip[], added: ClipsResult["added"] = null): ClipsResult => ({ clips, added, existing: null });

function Where() {
  const l = useLocation();
  return <span data-testid="where">{l.pathname}</span>;
}
function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <Where />
    </MemoryRouter>,
  );
}
const panel = async () => within(await screen.findByRole("region", { name: "Clips" }));
const row = (name: string) => screen.getByRole("listitem", { name });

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
  a.getEdit.mockResolvedValue(mkView());
  a.getClips.mockResolvedValue({ clips: [] });
  a.revealExport.mockResolvedValue(undefined);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

const ALL = [
  clip("a", 150, exported()),
  clip("b", 450, { export_state: "changed" }),
  clip("c", 600),
  clip("d", 800, { stale: true, has_edit: true }),
  clip("e", 900, { seconds: 11.2, end: 911.2, in_range: false, bars: 6 }),
  clip("f", 1000, { name: "Song 1 · 0:12–1:36", seconds: 84, end: 1084, in_range: false, bars: 44 }),
];

describe("the Clips list", () => {
  it("each tile has its name, its length, a vertical thumbnail and its state (in the button's name; said under the tile when there is something to say)", async () => {
    a.getClips.mockResolvedValue({ clips: ALL });
    renderAt("/p/p1/clips");
    const p = await panel();
    await p.findByText("Clip a");
    const want: [string, string][] = [
      ["Clip a", "Exported"],
      ["Clip b", "Changed since export"],
      ["Clip c", "Not exported yet"],
      ["Clip d", "Needs a fresh cut"],
      ["Clip e", "Too short: 0:11"],
      ["Song 1 · 0:12–1:36", "Too long for a Reel: 1:24"],
    ];
    for (const [name, state] of want) {
      const r = within(row(name));
      if (state === "Not exported yet") expect(r.queryByText(state)).toBeNull();
      else expect(r.getByText(state)).toHaveClass("clip-state");
      expect(r.getByRole("button", { name: new RegExp(`^Open .*, ${state.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) })).toHaveClass("clip-main");
      expect(r.getByTestId("clip-thumb")).toBeInTheDocument();
    }
    expect(within(row("Clip a")).getByText("0:42")).toBeInTheDocument();
    expect(within(row("Song 1 · 0:12–1:36")).getByText("1:24")).toBeInTheDocument();
    // without a picture (no thumb_key) the thumbnail is the stand-in: the colour of the camera on screen at the
    // clip's start (Cam 1 at 150 s, Cam 2 at 450 s)
    expect(within(row("Clip a")).getByTestId("clip-thumb").style.getPropertyValue("--thumb-cam")).toBe("var(--cam-1)");
    expect(within(row("Clip b")).getByTestId("clip-thumb").style.getPropertyValue("--thumb-cam")).toBe("var(--cam-2)");
    expect(within(row("Clip a")).getByTestId("clip-thumb").querySelector("img")).toBeNull();
  });

  it("the best clip comes first with a Best tag, then by rank, then the clips without one in set order", async () => {
    a.getClips.mockResolvedValue({
      clips: [clip("a", 150, { score: 0.5, rank: 3 }), clip("b", 300), clip("c", 600, { score: 0.8, rank: 1 }), clip("d", 800, { score: 0.7, rank: 2 }), clip("e", 200)],
    });
    renderAt("/p/p1/clips");
    const p = await panel();
    await p.findByText("Clip a");
    expect(p.getAllByRole("listitem").map((r) => r.getAttribute("data-clip-id")).filter(Boolean)).toEqual(["c", "d", "a", "e", "b"]);
    expect(p.getAllByText("Best")).toHaveLength(1);
    expect(within(row("Clip c")).getByText("Best")).toBeInTheDocument();
    expect(within(row("Clip c")).getByRole("button", { name: /^Open .*, best clip, Not exported yet$/ })).toHaveClass("clip-main");
  });

  it("one ranked clip alone is not called the best", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("a", 150, { score: 0.5, rank: 1 }), clip("b", 300)] });
    renderAt("/p/p1/clips");
    const p = await panel();
    await p.findByText("Clip a");
    expect(p.queryByText("Best")).toBeNull();
  });

  it("a clip with a picture shows its first cut, keyed so a new picture is fetched again", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("a", 150, { thumb_key: "k1a2b3c4d5e6" }), clip("b", 450, { thumb_key: null })] });
    renderAt("/p/p1/clips");
    const p = await panel();
    await p.findByText("Clip a");
    const thumb = within(row("Clip a")).getByTestId("clip-thumb");
    expect(thumb).toHaveAttribute("aria-hidden", "true");
    const img = thumb.querySelector("img")!;
    expect(img).not.toBeNull();
    expect(img.getAttribute("src")).toBe("/api/projects/p1/clips/a/thumb?k=k1a2b3c4d5e6");
    expect(img).toHaveAttribute("alt", "");
    expect(img).not.toHaveAttribute("loading");  // a short list of small images: loaded at once
    // the camera's colour stays underneath as the stand-in
    expect(thumb.style.getPropertyValue("--thumb-cam")).toBe("var(--cam-1)");
    // no picture: the colour tile alone
    const none = within(row("Clip b")).getByTestId("clip-thumb");
    expect(none.querySelector("img")).toBeNull();
    expect(none.style.getPropertyValue("--thumb-cam")).toBe("var(--cam-2)");
  });

  it("a picture that fails to load falls back to the camera's colour", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("a", 150, { thumb_key: "k1a2b3c4d5e6" })] });
    renderAt("/p/p1/clips");
    const p = await panel();
    await p.findByText("Clip a");
    const thumb = within(row("Clip a")).getByTestId("clip-thumb");
    fireEvent.error(thumb.querySelector("img")!);
    expect(thumb.querySelector("img")).toBeNull();
    expect(thumb.style.getPropertyValue("--thumb-cam")).toBe("var(--cam-1)");
  });

  it("Export all counts only the clips that can go, says which are left out and why, and exports them", async () => {
    a.getClips.mockResolvedValue({ clips: ALL });
    a.exportClips.mockResolvedValue({
      path: "/x/exports/SET 012 · Clips 2026-11-18 2140.xml", exported: ["a", "b", "c"],
      skipped: [{ id: "d", name: "Clip d", reason: "Re-cut it first: something in it changed" }], warnings: [],
    });
    renderAt("/p/p1/clips");
    const p = await panel();
    const go = await p.findByRole("button", { name: "Export all to Premiere" });
    expect(go).toHaveAttribute("title", "One Premiere file, one 1080×1920 sequence per clip");
    expect(go).toHaveClass("primary");
    expect(screen.getAllByRole("button").filter((b) => b.classList.contains("primary"))).toHaveLength(1); // one accent
    expect(p.getByText("“Song 1 · 0:12–1:36” is left out: it's longer than 60 s.")).toBeInTheDocument();
    expect(p.getByText("“Clip e” is left out: it's shorter than 15 s.")).toBeInTheDocument();
    expect(p.getByText("“Clip d” is left out: it needs a fresh cut first.")).toBeInTheDocument();
    fireEvent.click(go);
    await waitFor(() => expect(a.exportClips).toHaveBeenCalledWith("p1", "all"));
    const res = within(await p.findByRole("status", { name: "Export result" }));
    expect(res.getByText("SET 012 · Clips 2026-11-18 2140.xml")).toBeInTheDocument();
    expect(res.queryByText(/Clip d/)).toBeNull(); // already named in the left-out list: not said twice
    fireEvent.click(res.getByRole("button", { name: /show in Finder/ }));
    expect(a.revealExport).toHaveBeenCalledWith("p1", "/x/exports/SET 012 · Clips 2026-11-18 2140.xml");
  });

  it("a refused export says why in plain words", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("c", 600)] });
    a.exportClips.mockRejectedValue(new ApiError(409, "master_offline", ""));
    renderAt("/p/p1/clips");
    const p = await panel();
    fireEvent.click(await p.findByRole("button", { name: "Export all to Premiere" }));
    expect(await p.findByText("The music is offline. Reconnect it, then export.")).toBeInTheDocument();
  });

  it("with no clip that can go, Export all is off", async () => {
    a.getClips.mockResolvedValue({ clips: [ALL[5]] });
    renderAt("/p/p1/clips");
    const p = await panel();
    expect(await p.findByRole("button", { name: "Export all to Premiere" })).toBeDisabled();
  });

  it("Add a clip for every drop (a plain button in the head once there are clips) sends one op and says what it added", async () => {
    // the clips arrive after the panel is on screen (as on a slow runner): the head counts them once they are in
    a.getClips.mockImplementation(() => new Promise((r) => setTimeout(() => r({ clips: [clip("c", 600)] }), 30)));
    a.patchClips.mockResolvedValue(result([clip("c", 600), clip("n1", 394), clip("n2", 1000)], ["n1", "n2"]));
    renderAt("/p/p1/clips");
    const p = await panel();
    await p.findByRole("listitem", { name: "Clip c" }); // loaded: the panel itself is on screen before its clips
    expect(p.getByText("1")).toBeInTheDocument(); // the head counts the clips
    // one rare action: a plain quiet button in the head, not a ⋯ menu of one (and not the accent one)
    expect(p.queryByRole("button", { name: "Clips actions" })).toBeNull();
    expect(await p.findByRole("button", { name: "Add a clip for every drop" })).not.toHaveClass("primary");
    fireEvent.click(await p.findByRole("button", { name: "Add a clip for every drop" }));
    await waitFor(() => expect(a.patchClips).toHaveBeenCalledWith("p1", [{ op: "add_every_drop" }]));
    await waitFor(() => expect(screen.getByTestId("tl-live")).toHaveTextContent("Added 2 clips."));
    expect(await p.findByText("Clip n2")).toBeInTheDocument();
  });

  it("with no clips, adding one for every drop is the accent button", async () => {
    renderAt("/p/p1/clips");
    const p = await panel();
    expect(await p.findByRole("button", { name: "Add a clip for every drop" })).toHaveClass("primary");
    expect(p.getByText("No clips yet")).toBeInTheDocument();
    expect(p.queryByRole("button", { name: /^Export all/ })).toBeNull();
    expect(p.queryByRole("button", { name: "Clips actions" })).toBeNull();
    expect(screen.getByRole("region", { name: "Next step" })).toHaveTextContent("No clips yet");
  });

  it("the first visit with no clips adds one for every drop; it counts as done only once clips were made", async () => {
    a.patchClips.mockResolvedValue(result([])); // nothing added (no drops yet): not done, and not asked twice in one visit
    const { unmount } = renderAt("/p/p1/clips");
    await waitFor(() => expect(a.patchClips).toHaveBeenCalledWith("p1", [{ op: "add_every_drop" }]));
    expect(await (await panel()).findByRole("button", { name: "Add a clip for every drop" })).toBeEnabled();
    await new Promise((r) => setTimeout(r, 20));
    expect(a.patchClips).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem("boothsync:clips-auto:p1")).toBeNull();
    unmount();
    // the next visit tries again, and this time clips are made: remembered
    a.patchClips.mockResolvedValue({ ...result([clip("c", 600)]), added: ["c"] });
    renderAt("/p/p1/clips");
    await waitFor(() => expect(a.patchClips).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(localStorage.getItem("boothsync:clips-auto:p1")).toBe("true"));
  });

  it("a project that already had its first clips made is left empty", async () => {
    localStorage.setItem("boothsync:clips-auto:p1", "true");
    renderAt("/p/p1/clips");
    expect(await (await panel()).findByRole("button", { name: "Add a clip for every drop" })).toBeEnabled();
    await new Promise((r) => setTimeout(r, 20));
    expect(a.patchClips).not.toHaveBeenCalled();
  });

  it("clicking a tile opens it at /p/:id/clips/:clipId, still the Clips step", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("c", 600)] });
    renderAt("/p/p1/clips");
    const p = await panel();
    fireEvent.click(await within(await p.findByRole("listitem", { name: "Clip c" })).findByRole("button", { name: /^Open Clip c/ }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/clips/c"));
    expect(screen.getByRole("link", { name: "Clips" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("region", { name: "Next step" })).toHaveTextContent("The bright part is your clip");
    fireEvent.click(await screen.findByRole("link", { name: "All clips" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(/^\/p\/p1\/clips$/));
  });

  it("the strip counts the clips and points at Open", async () => {
    a.getClips.mockResolvedValue({ clips: ALL });
    renderAt("/p/p1/clips");
    await panel();
    await waitFor(() => expect(screen.getByRole("region", { name: "Next step" })).toHaveTextContent("Open a clip to trim or frame it"));
  });

  it("once every clip is exported the strip says so and offers Show in Finder", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("a", 150, exported())] });
    renderAt("/p/p1/clips");
    await panel();
    const strip = within(await screen.findByRole("region", { name: "Next step" }));
    expect(await strip.findByText("Exported. In Premiere, choose File, then Import")).toBeInTheDocument();
    fireEvent.click(strip.getByRole("button", { name: "Show in Finder" }));
    expect(a.revealExport).toHaveBeenCalledWith("p1", "/x/exports/SET 012 · Clips 2026-11-18 2140.xml");
  });
});

describe("the step bar's Clips", () => {
  it("shows ✓ only when every clip is exported and current", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("a", 150, exported()), clip("b", 450, exported())] });
    const { unmount } = renderAt("/p/p1/cuts");
    expect(await screen.findByRole("link", { name: "Clips, done" })).toBeInTheDocument();
    unmount();
    a.getClips.mockResolvedValue({ clips: [clip("a", 150, exported()), clip("b", 450, { export_state: "changed" })] });
    renderAt("/p/p1/cuts");
    await screen.findByRole("group", { name: "Cuts" });
    await waitFor(() => expect(a.getClips).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByRole("link", { name: "Clips" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Clips, done" })).toBeNull();
  });
});
