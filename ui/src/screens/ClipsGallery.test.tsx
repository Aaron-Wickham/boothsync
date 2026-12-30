import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Clip, ClipsResult, Edit, EditSettings, EditView, EngineEvent, Job, Shot } from "../api/types";
import { FX } from "../lib/fxFixture";
import { ready } from "../test/analysisFixtures";
import { quiet } from "../test/quiet";
import { cam, media, project, rec, seeStepTours, sync } from "../test/fixtures";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    videoApi: { ...actual.videoApi, get: async () => (await import("../test/videoFixtures")).videoView({}, { for: "clip" }) },
    api: {
      ...actual.api,
      getProject: vi.fn(), projectJobs: vi.fn(), health: vi.fn(), waveform: vi.fn(), getAnalysis: vi.fn(), patchOverrides: vi.fn(),
      getEdit: vi.fn(), generateEdit: vi.fn(), patchEditSettings: vi.fn(), patchShots: vi.fn(), patchEffects: vi.fn(), saveDefaultsFromProject: vi.fn(),
      getClips: vi.fn(), patchClips: vi.fn(), setClipsLength: vi.fn(), setClipsSpans: vi.fn(), exportClips: vi.fn(), revealExport: vi.fn(), clipEdit: vi.fn(), getFraming: vi.fn(),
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
/** one clip's own routes: every clip answers with these */
const generate = vi.fn();
let emit: (e: EngineEvent) => void = () => {};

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
const savedVideo: Partial<Clip> = { export_state: "current", last_export: { path: "/x/exports/SET 012 · Clip g.mp4", at: "2026-11-18T21:40:00Z", fingerprint: "f" } };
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
/** the cards' clips, in the order shown */
const ids = (p: Awaited<ReturnType<typeof panel>>) => p.getAllByRole("listitem").map((r) => r.getAttribute("data-clip-id"));
const primaries = () => [...screen.getAllByRole("button"), ...screen.queryAllByRole("link")].filter((b) => b.classList.contains("primary"));
const job = (target: string, over: Partial<Job> = {}): Job => ({ id: `j-${target}`, kind: "render", project_id: "p1", target, status: "queued", progress: 0, message: "", error: null, ...over });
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
  vi.mocked(subscribe).mockImplementation((cb) => {
    emit = cb;
    return () => {};
  });
  generate.mockResolvedValue(mkView());
  a.clipEdit.mockReturnValue({ getEdit: vi.fn().mockResolvedValue(mkView()), generateEdit: generate } as never);
  a.getFraming.mockResolvedValue({ framing: {}, people: {} });
  vi.mocked(startRender).mockImplementation(async (_p, what) => job("clip_id" in what ? what.clip_id : "full_set"));
  vi.mocked(renderResult).mockResolvedValue({ path: "/x/exports/c.mp4", seconds: 40, encoder: "h264", frames: 1200, notes: [] });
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
  clip("g", 1200, savedVideo),
];

describe("the Clips page", () => {
  it("no camera in time with the music: nothing to save, and Save says why", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("a", 150)] });
    a.getProject.mockResolvedValue({ ...set012(), sync: {} });
    renderAt("/p/p1/clips");
    const save = await (await panel()).findByRole("button", { name: "Save all clips" });
    expect(save).toBeDisabled();
    expect(save).toHaveAttribute("title", "No camera is in time yet. Sync one, then export.");
  });

  it("is cards alone: no timeline, no picture, no Next pill, and one accent button", async () => {
    a.getClips.mockResolvedValue({ clips: ALL });
    renderAt("/p/p1/clips");
    const p = await panel();
    await p.findByText("Clip a");
    expect(screen.queryByTestId("tracks")).toBeNull();
    expect(screen.queryByRole("region", { name: "Program" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Next: / })).toBeNull();
    expect(screen.getByRole("link", { name: "Clips" })).toHaveAttribute("aria-current", "page");
    expect(primaries()).toHaveLength(1);
  });

  it("each card says its name, length and state, and shows its picture", async () => {
    a.getClips.mockResolvedValue({ clips: ALL });
    renderAt("/p/p1/clips");
    const p = await panel();
    await p.findByText("Clip a");
    const want: [string, string][] = [
      ["Clip a", "In a Premiere file"],
      ["Clip b", "Changed since saved"],
      ["Clip c", "Not saved yet"],
      ["Clip d", "Needs a re-cut"],
      ["Clip e", "Too short: 0:11"],
      ["Song 1 · 0:12–1:36", "Too long for a Reel: 1:24"],
      ["Clip g", "Saved"],
    ];
    for (const [name, state] of want) {
      const r = within(row(name));
      expect(r.getByText(state).closest(".clip-state")).not.toBeNull();
      expect(r.getByRole("button", { name: new RegExp(`^Open .*, ${state.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) })).toHaveClass("clip-main");
      expect(r.getByTestId("clip-thumb")).toBeInTheDocument();
    }
    expect(within(row("Clip a")).getByText("0:42")).toBeInTheDocument();
    // without a picture (no thumb_key) it is the colour of the camera on screen at the clip's start
    expect(within(row("Clip a")).getByTestId("clip-thumb").style.getPropertyValue("--thumb-cam")).toBe("var(--cam-1)");
    expect(within(row("Clip b")).getByTestId("clip-thumb").style.getPropertyValue("--thumb-cam")).toBe("var(--cam-2)");
    expect(within(row("Clip a")).getByTestId("clip-thumb").querySelector("img")).toBeNull();
  });

  it("the best clip comes first and says so, then by rank, then the clips without one in set order", async () => {
    a.getClips.mockResolvedValue({
      clips: [clip("a", 150, { score: 0.5, rank: 3 }), clip("b", 300), clip("c", 600, { score: 0.8, rank: 1 }), clip("d", 800, { score: 0.7, rank: 2 }), clip("e", 200)],
    });
    renderAt("/p/p1/clips");
    const p = await panel();
    await p.findByText("Clip a");
    expect(ids(p)).toEqual(["c", "d", "a", "e", "b"]);
    expect(p.getAllByText("Best pick")).toHaveLength(1);
    expect(within(row("Clip c")).getByRole("button", { name: /^Open .*, Best pick, Not saved yet$/ })).toHaveClass("clip-main");
  });

  it("a clip with a picture shows its first cut, keyed so a new picture is fetched again; a failed one falls back to the color", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("a", 150, { thumb_key: "k1a2b3c4d5e6" })] });
    renderAt("/p/p1/clips");
    const p = await panel();
    await p.findByText("Clip a");
    const thumb = within(row("Clip a")).getByTestId("clip-thumb");
    const img = thumb.querySelector("img")!;
    expect(img.getAttribute("src")).toBe("/api/projects/p1/clips/a/thumb?k=k1a2b3c4d5e6");
    expect(img).toHaveAttribute("alt", "");
    fireEvent.error(img);
    expect(thumb.querySelector("img")).toBeNull();
    expect(thumb).toHaveTextContent("No picture");
    expect(thumb.style.getPropertyValue("--thumb-cam")).toBe("var(--cam-1)");
  });

  it("Play plays the clip's own cuts on its card, without sound; Stop ends it", async () => {
    const pj = set012();
    pj.cameras.forEach((c) => c.recordings.forEach((r) => (r.proxy_path = `/x/${r.id}.mp4`)));
    a.getProject.mockResolvedValue(pj);
    a.getClips.mockResolvedValue({ clips: [clip("a", 390)] }); // Cam 1, then Cam 2 from 410
    renderAt("/p/p1/clips");
    const p = await panel();
    fireEvent.click(await p.findByRole("button", { name: "Play Clip a" }));
    await waitFor(() => expect(row("Clip a").querySelectorAll("video")).toHaveLength(2));
    for (const v of row("Clip a").querySelectorAll("video")) expect(v.muted).toBe(true);
    await waitFor(() => expect(row("Clip a").querySelector('video[data-on="true"]')?.getAttribute("data-rec")).toBe("r1"));
    fireEvent.click(p.getByRole("button", { name: "Stop Clip a" }));
    expect(row("Clip a").querySelector("video")).toBeNull();
    expect(screen.getByTestId("where")).toHaveTextContent(/^\/p\/p1\/clips$/); // playing never opens it
  });

  it("clicking a card opens it at /p/:id/clips/:clipId, still the Clips step; Back to clips returns to its card", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("b", 300), clip("c", 600)] });
    renderAt("/p/p1/clips");
    const p = await panel();
    fireEvent.click(await p.findByRole("button", { name: /^Open Clip c/ }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/clips/c"));
    expect(screen.getByRole("link", { name: "Clips" })).toHaveAttribute("aria-current", "page");
    expect(await screen.findByTestId("tracks")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Back to clips" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(/^\/p\/p1\/clips$/));
    await waitFor(async () => expect((await panel()).getByRole("button", { name: /^Open Clip c/ })).toHaveFocus());
  });

  it("Not saved yet hides the saved ones, and shows only when there are some of each", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("c", 600), clip("g", 1200, savedVideo)] });
    const { unmount } = renderAt("/p/p1/clips");
    const p = await panel();
    await p.findByText("Clip g");
    fireEvent.click(p.getByRole("radio", { name: "Not saved yet" }));
    expect(ids(p)).toEqual(["c"]);
    unmount();
    a.getClips.mockResolvedValue({ clips: [clip("c", 600)] });
    renderAt("/p/p1/clips");
    const q = await panel();
    await q.findByText("Clip c");
    expect(q.queryByRole("radio", { name: "Not saved yet" })).toBeNull();
  });
});

describe("Clips page: saving", () => {
  it("saves the clips that can go and aren't saved yet; each card shows its own progress", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("c", 600), clip("h", 700), clip("d", 800, { stale: true }), clip("g", 1200, savedVideo)] });
    renderAt("/p/p1/clips");
    const p = await panel();
    fireEvent.click(await p.findByRole("button", { name: "Save 2 clips" }));
    await waitFor(() => expect(vi.mocked(startRender).mock.calls.map(([, w]) => w)).toEqual([{ clip_id: "c" }, { clip_id: "h" }]));
    act(() => emit({ type: "job", job: job("c", { status: "running", progress: 0.4 }) } as EngineEvent));
    expect(await within(row("Clip c")).findByText("Saving 40%")).toBeInTheDocument();
    expect(within(row("Clip h")).getByText("Waiting to save")).toBeInTheDocument();
    act(() => emit({ type: "job", job: job("c", { status: "done", progress: 1 }) } as EngineEvent));
    expect(await within(row("Clip c")).findByText("Saved")).toBeInTheDocument();
    act(() => emit({ type: "job", job: job("h", { status: "failed", error: "disk" }) } as EngineEvent));
    expect(await within(row("Clip h")).findByText("Couldn't save")).toBeInTheDocument();
    vi.mocked(startRender).mockClear();
    fireEvent.click(within(row("Clip h")).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(startRender).toHaveBeenCalledWith("p1", { clip_id: "h" }));
  });

  it("with none that can go, Save is off", async () => {
    a.getClips.mockResolvedValue({ clips: [ALL[5]] });
    renderAt("/p/p1/clips");
    expect(await (await panel()).findByRole("button", { name: "Save all clips" })).toBeDisabled();
  });

  it("every clip saved: Save all again is there, and not the accent", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("g", 1200, savedVideo)] });
    renderAt("/p/p1/clips");
    expect(await (await panel()).findByRole("button", { name: "Save all again" })).not.toHaveClass("primary");
  });

  it("a refused Premiere export says why in plain words", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("c", 600)] });
    a.exportClips.mockRejectedValue(new ApiError(409, "master_offline", ""));
    renderAt("/p/p1/clips");
    const p = await panel();
    await p.findByText("Clip c");
    fireEvent.click(p.getByRole("button", { name: "More for your clips" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Export all to Premiere" }));
    expect(await p.findByText("The music is offline. Reconnect it, then export.")).toBeInTheDocument();
  });
});

describe("Clips page: Video settings", () => {
  it("shows a clip that can be drawn, not the first one when it needs a re-cut", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("c", 600, { stale: true }), clip("d", 800)] });
    renderAt("/p/p1/clips");
    fireEvent.click(await screen.findByRole("button", { name: "Video settings" }));
    await waitFor(() => expect(document.querySelector(".all-stage img")?.getAttribute("src")).toContain("clip_id=d"));
  });
});

describe("Clips page: re-cutting", () => {
  it("one clip out of date is one click on its card", async () => {
    a.getClips.mockResolvedValueOnce({ clips: [clip("c", 600), clip("d", 800, { stale: true })] }).mockResolvedValue({ clips: [clip("c", 600), clip("d", 800)] });
    renderAt("/p/p1/clips");
    const p = await panel();
    await p.findByText("Clip d");
    expect(p.queryByRole("button", { name: "Re-cut all" })).toBeNull(); // one: its card is enough
    fireEvent.click(within(row("Clip d")).getByRole("button", { name: "Re-cut" }));
    await waitFor(() => expect(a.clipEdit).toHaveBeenCalledWith("p1", "d"));
    expect(generate).toHaveBeenCalledWith({});
    expect(await within(row("Clip d")).findByText("Not saved yet")).toBeInTheDocument();
  });

  it("several are said once, with Re-cut all; one that fails keeps Try again", async () => {
    const stale = [clip("c", 600, { stale: true }), clip("d", 800, { stale: true }), clip("e", 950)];
    a.getClips.mockResolvedValue({ clips: stale });
    generate.mockResolvedValueOnce(mkView()).mockRejectedValueOnce(new ApiError(500, "boom"));
    renderAt("/p/p1/clips");
    const p = await panel();
    expect(await p.findByText("The song map or sync changed, so 2 clips need a re-cut.")).toBeInTheDocument();
    a.getClips.mockResolvedValue({ clips: [clip("c", 600), stale[1], stale[2]] });
    fireEvent.click(p.getByRole("button", { name: "Re-cut all" }));
    await waitFor(() => expect(a.clipEdit.mock.calls.map(([, id]) => id)).toEqual(["c", "d"]));
    expect(await within(row("Clip d")).findByText("Couldn't re-cut")).toBeInTheDocument();
    expect(await within(row("Clip c")).findByText("Not saved yet")).toBeInTheDocument();
    fireEvent.click(within(row("Clip d")).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(generate).toHaveBeenCalledTimes(3));
  });

  it("when nothing can be saved before it, Re-cut all is the accent", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("c", 600, { stale: true }), clip("d", 800, { stale: true })] });
    renderAt("/p/p1/clips");
    const p = await panel();
    expect(await p.findByRole("button", { name: "Re-cut all" })).toHaveClass("primary");
    expect(primaries()).toHaveLength(1);
  });
});

describe("Clips page: adding", () => {
  it("Add a clip opens the set's songs and drops; a click on a drop makes its clip and focuses its card", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("c", 600)] });
    a.patchClips.mockResolvedValue(result([clip("c", 600), clip("n", 394, { name: "Song 1 · Drop 1" })], "n"));
    renderAt("/p/p1/clips");
    const p = await panel();
    await p.findByText("Clip c");
    fireEvent.keyDown(window, { code: "KeyC", key: "c" });
    const d = within(await screen.findByRole("dialog", { name: "Add a clip" }));
    expect(within(d.getByRole("group", { name: "Songs in your set" })).getAllByRole("button").length).toBeGreaterThan(1);
    fireEvent.click(within(d.getByRole("group", { name: "Drops in this song" })).getByRole("button", { name: /^Drop 1/ }));
    await waitFor(() => expect(a.patchClips).toHaveBeenCalledWith("p1", [{ op: "add_drop", t: 410 }]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(p.getByRole("button", { name: /^Open Song 1 · Drop 1/ })).toHaveFocus());
  });

  it("a drag over the sound picks a part; under 15 s it can't be added", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("c", 600)] });
    a.patchClips.mockResolvedValue(result([clip("c", 600)], null));
    renderAt("/p/p1/clips");
    const p = await panel();
    await p.findByText("Clip c");
    fireEvent.click(p.getByRole("button", { name: "Add a clip" }));
    const d = within(await screen.findByRole("dialog", { name: "Add a clip" }));
    const wave = d.getByTestId("pick-wave");
    const add = d.getByRole("button", { name: "Add this part" });
    expect(add).toBeDisabled();
    fireEvent.pointerDown(wave, { clientX: 100, pointerId: 1, button: 0 });
    fireEvent.pointerMove(window, { clientX: 105, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 105, pointerId: 1 });
    expect(d.getByRole("status")).toHaveTextContent("is too short. A clip is at least 15 seconds.");
    expect(add).toBeDisabled();
    fireEvent.pointerDown(wave, { clientX: 100, pointerId: 1, button: 0 });
    fireEvent.pointerMove(window, { clientX: 140, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 140, pointerId: 1 });
    expect(add).toBeEnabled();
    fireEvent.click(add);
    await waitFor(() => expect(a.patchClips).toHaveBeenCalledWith("p1", [expect.objectContaining({ op: "add_span" })]));
  });

  it("a refused add keeps the picker open and says why", async () => {
    a.getClips.mockResolvedValue({ clips: [clip("c", 600)] });
    a.patchClips.mockRejectedValue(new ApiError(0, "network", "down"));
    renderAt("/p/p1/clips");
    const p = await panel();
    await p.findByText("Clip c");
    fireEvent.click(p.getByRole("button", { name: "Add a clip" }));
    const d = within(await screen.findByRole("dialog", { name: "Add a clip" }));
    fireEvent.click(d.getByRole("button", { name: /^Drop 1/ }));
    expect(await d.findByRole("alert")).toHaveTextContent("Couldn't add the clip.");
  });
});

describe("Clips page: choosing several, and deleting", () => {
  const three = [clip("a", 150), clip("b", 450), clip("c", 600)];

  it("Select ticks cards, and saves only those", async () => {
    a.getClips.mockResolvedValue({ clips: three });
    renderAt("/p/p1/clips");
    const p = await panel();
    await p.findByText("Clip a");
    fireEvent.click(p.getByRole("button", { name: "Select" }));
    fireEvent.click(p.getByRole("button", { name: /^Select Clip a/ }));
    fireEvent.click(p.getByRole("button", { name: /^Select Clip c/ }));
    expect(p.getByText("2 clips selected")).toBeInTheDocument();
    expect(primaries()).toHaveLength(1);
    fireEvent.click(p.getByRole("button", { name: "Save 2 clips" }));
    await waitFor(() => expect(vi.mocked(startRender).mock.calls.map(([, w]) => w)).toEqual([{ clip_id: "a" }, { clip_id: "c" }]));
  });

  it("Length makes the chosen clips one length in one request, and says what was left as before", async () => {
    a.getClips.mockResolvedValue({ clips: three });
    const before = [{ id: "a", start: 150, end: 190 }, { id: "c", start: 600, end: 640 }];
    a.setClipsLength.mockResolvedValueOnce({ clips: three, changed: ["a", "c"], refused: [], before }).mockResolvedValueOnce({ clips: three, changed: ["a"], refused: [{ id: "c", detail: "A clip is 15 to 60 seconds." }], before: [before[0]] });
    a.setClipsSpans.mockResolvedValue({ clips: three, changed: ["a", "c"], refused: [], before: [] });
    renderAt("/p/p1/clips");
    const p = await panel();
    await p.findByText("Clip a");
    fireEvent.click(p.getByRole("button", { name: "Select" }));
    const length = () => within(p.getByRole("radiogroup", { name: "Length of the selected clips" }));
    expect(length().getByRole("radio", { name: "60 s" })).toBeDisabled(); // nothing chosen yet
    fireEvent.click(p.getByRole("button", { name: /^Select Clip a/ }));
    fireEvent.click(p.getByRole("button", { name: /^Select Clip c/ }));
    fireEvent.click(length().getByRole("radio", { name: "60 s" }));
    await waitFor(() => expect(a.setClipsLength).toHaveBeenCalledWith("p1", ["a", "c"], 60));
    await waitFor(() => expect(length().getByRole("radio", { name: "30 s" })).toBeEnabled());
    expect(p.getByText("2 clips selected")).toBeInTheDocument(); // still choosing: another change can follow
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(a.setClipsSpans).toHaveBeenCalledWith("p1", before));
    fireEvent.click(length().getByRole("radio", { name: "30 s" }));
    expect(await p.findByText("1 clip was left as before. A clip is 15 to 60 seconds.")).toBeInTheDocument();
  });

  it("deleting asks first; Keep changes nothing; the delete is one request and one Undo", async () => {
    a.getClips.mockResolvedValue({ clips: three });
    a.patchClips.mockResolvedValueOnce(result([three[1]])).mockResolvedValueOnce(result(three));
    renderAt("/p/p1/clips");
    const p = await panel();
    await p.findByText("Clip a");
    fireEvent.click(p.getByRole("button", { name: "Select" }));
    fireEvent.click(p.getByRole("button", { name: /^Select Clip a/ }));
    fireEvent.click(p.getByRole("button", { name: /^Select Clip c/ }));
    fireEvent.click(p.getByRole("button", { name: "Delete" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Delete 2 clips?" })).getByRole("button", { name: "Keep" }));
    expect(a.patchClips).not.toHaveBeenCalled();
    fireEvent.click(p.getByRole("button", { name: "Delete" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Delete 2 clips?" })).getByRole("button", { name: "Delete 2 clips" }));
    await waitFor(() => expect(a.patchClips).toHaveBeenCalledWith("p1", [{ op: "remove", id: "a" }, { op: "remove", id: "c" }]));
    await waitFor(() => expect(ids(p)).toEqual(["b"]));
    fireEvent.keyDown(window, { code: "KeyZ", key: "z", metaKey: true });
    await waitFor(() => expect(ids(p)).toEqual(["a", "b", "c"]));
    expect((a.patchClips.mock.calls[1][1][0] as { op: string }).op).toBe("restore");
  });
});

describe("Clips page: nothing to show yet", () => {
  it("loading shows empty cards; a failed load says so with Try again", async () => {
    let fail: (e: unknown) => void = () => {};
    a.getClips.mockImplementationOnce(() => new Promise((_, no) => (fail = no))).mockResolvedValue({ clips: [clip("c", 600)] });
    renderAt("/p/p1/clips");
    expect(await screen.findByTestId("clips-loading")).toHaveAttribute("aria-busy", "true");
    await waitFor(() => expect(a.getClips).toHaveBeenCalled()); // the cards can show before the clips are asked for
    act(() => fail(new ApiError(0, "network", "down")));
    const p = await panel();
    expect(await p.findByText("Couldn't load your clips.")).toBeInTheDocument();
    fireEvent.click(p.getByRole("button", { name: "Try again" }));
    expect(await p.findByText("Clip c")).toBeInTheDocument();
  });

  it("while the music is read it says so, and makes no clips until it is done", async () => {
    a.getAnalysis.mockResolvedValue({ status: "running", job_id: "a1", progress: 0.4 });
    renderAt("/p/p1/clips");
    const p = await panel();
    expect(await p.findByText("Reading your music")).toBeInTheDocument();
    expect(a.patchClips).not.toHaveBeenCalled();
  });

  it("a set with no drops leads to Drops, and doesn't offer a clip for every drop", async () => {
    localStorage.setItem("boothsync:clips-auto:p1", "true");
    a.getAnalysis.mockResolvedValue(ready({ drops: [] }));
    renderAt("/p/p1/clips");
    const p = await panel();
    expect(await p.findByText("No drops yet")).toBeInTheDocument();
    expect(p.getByRole("link", { name: "Go to Drops" })).toHaveClass("primary");
    expect(p.queryByRole("button", { name: "Add a clip for every drop" })).toBeNull();
  });

  it("with no clips, adding one for every drop is the accent button", async () => {
    localStorage.setItem("boothsync:clips-auto:p1", "true"); // made once, then deleted: left empty
    renderAt("/p/p1/clips");
    const p = await panel();
    expect(await p.findByText("No clips yet")).toBeInTheDocument();
    const add = p.getByRole("button", { name: "Add a clip for every drop" });
    expect(primaries()).toEqual([add]);
    expect(a.patchClips).not.toHaveBeenCalled();
    a.patchClips.mockResolvedValue(result([clip("n1", 394), clip("n2", 1000)], ["n1", "n2"]));
    fireEvent.click(add);
    await waitFor(() => expect(a.patchClips).toHaveBeenCalledWith("p1", [{ op: "add_every_drop" }]));
    await waitFor(() => expect(screen.getByTestId("tl-live")).toHaveTextContent("Added 2 clips."));
    expect(await p.findByText("Clip n2")).toBeInTheDocument();
  });

  it("the first visit with no clips adds one for every drop; it counts as done only once clips were made", async () => {
    a.patchClips.mockResolvedValue(result([], [])); // nothing added (no drops yet): not done, and not asked twice in one visit
    const { unmount } = renderAt("/p/p1/clips");
    await waitFor(() => expect(a.patchClips).toHaveBeenCalledWith("p1", [{ op: "add_every_drop" }]));
    expect(await (await panel()).findByText("No drops yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to Drops" })).toHaveAttribute("href", "/p/p1/drops");
    await quiet();
    expect(a.patchClips).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem("boothsync:clips-auto:p1")).toBeNull();
    unmount();
    // the next visit tries again, and this time clips are made: remembered
    a.patchClips.mockResolvedValue(result([clip("c", 600)], ["c"]));
    renderAt("/p/p1/clips");
    await waitFor(() => expect(a.patchClips).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(localStorage.getItem("boothsync:clips-auto:p1")).toBe("true"));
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
    await quiet();
    expect(screen.getByRole("link", { name: "Clips" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Clips, done" })).toBeNull();
  });
});
