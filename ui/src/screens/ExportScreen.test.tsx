/**
 * The Export screen: what to save, a row per setting that opens in place, the one accent Save button, the videos
 * while they are saved, and the editors' files with their result. The engine is a small fake: the settings live
 * in `state`, and each answer clamps them the way the engine does (limits from the picture and the room camera).
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Chapters, ChapterLine, Clip, ColourView, EngineEvent, ExportItem, ExportResult, ExportSettings, ExportView, Job, RoomCamera, RoomMic } from "../api/types";
import { cam, EXPORT_SETTINGS, EXPORT_VIEW, project, rec, sync } from "../test/fixtures";
import { RECIPE, SET_PRESETS, videoView } from "../test/videoFixtures";

const engine = vi.hoisted(() => ({ lost: false, heard: new Set<(e: EngineEvent) => void>() }));
vi.mock("../lib/engine", async () => {
  const { useEffect } = await import("react");
  return {
    useEngineEvents: (h: (e: EngineEvent) => void) => useEffect(() => (engine.heard.add(h), () => void engine.heard.delete(h))),
    useEngineLost: () => engine.lost,
  };
});
vi.mock("../api/client", async (orig) => {
  const real = await orig<typeof import("../api/client")>();
  return { ...real, colourApi: { ...real.colourApi, get: async () => null }, videoApi: { get: vi.fn(), test: vi.fn(), frameUrl: () => "/frame.jpg", frameWhy: async () => {} }, getMicDelay: vi.fn(), getLoudness: vi.fn(), getExportProgress: vi.fn(), exportFcpxml: vi.fn(), savePoster: vi.fn(), saveDescription: vi.fn(), startRender: vi.fn(), startBatch: vi.fn(), exportsApi: { list: vi.fn(), goOn: vi.fn(), order: vi.fn(), remove: vi.fn(), retry: vi.fn(), reveal: vi.fn(), clear: vi.fn() }, renderResult: vi.fn(), patchCameraMic: vi.fn(), api: { ...real.api, projectJobs: vi.fn(), pick: vi.fn(), cancelJob: vi.fn(), getExport: vi.fn(), getAnalysis: vi.fn(), reanalyze: vi.fn(), patchExport: vi.fn(), patchColour: vi.fn(), exportPremiere: vi.fn(), revealExport: vi.fn(), getPremiere: vi.fn(), openInPremiere: vi.fn(), patchRoom: vi.fn(), waveform: vi.fn() } };
});

import { api, ApiError, exportFcpxml, exportsApi, getExportProgress, getLoudness, getMicDelay, patchCameraMic, renderResult, saveDescription, savePoster, startBatch, startRender, videoApi } from "../api/client";
import { ExportScreen } from "../components/ExportScreen";
import type { AuditionPlayer } from "../lib/audition";
import { EditorExports } from "../lib/editorExport";
import { forgetExportPicks, pickClips } from "../lib/exportPicks";
import type { ClipsHook } from "../lib/useClips";
import { useExport } from "../lib/useExport";
import { JobsContext } from "../lib/useProject";
import { quiet } from "../test/quiet";
import { ToastProvider } from "../ui/Toast";

const a = vi.mocked(api);
const M0 = 100;
const M1 = 1900;
/** How far before and after the music any camera has picture. */
const PICTURE = { lead: 25, tail: 40 };
const ALL_CAMS: RoomCamera[] = [
  { camera_id: "c1", label: "GOPRO 1", has_sound: true, lead_max_s: 20, tail_max_s: 12 },
  { camera_id: "c2", label: "GOPRO 2", has_sound: true, lead_max_s: 9, tail_max_s: 30 },
  { camera_id: "c3", label: "Phone", has_sound: false, lead_max_s: 0, tail_max_s: 0 },
];
const DEFAULTS = EXPORT_SETTINGS;
const FILE = "/Volumes/T7/012/exports/SET 012 full set 2026-11-18 2140.xml";

let CAMS: RoomCamera[] = ALL_CAMS;
let state: ExportSettings;
let exported: { path: string; at: string; fingerprint: string } | null;
let blocked: ExportView["blocked_reason"];
let chapters: Chapters | null;
/** what a newer engine adds: where it saves, the frame rate, the description */
let extra: Partial<ExportView> = {};
/** the playhead */
let now = () => 0;
let colour: ColourView = { on: false, reference_id: "c1", cameras: [] };

/** The engine's view of `s`: limits from the picture and the room camera's sound, lead and tail clamped to them. */
function viewOf(s: ExportSettings): ExportView {
  const roomId = CAMS.some((c) => c.has_sound) ? (s.room_camera_id ?? "c1") : null;
  const room = CAMS.find((c) => c.camera_id === roomId) ?? { lead_max_s: PICTURE.lead, tail_max_s: PICTURE.tail };
  const lo = Math.ceil(Math.max(s.picture_fade_s, s.room_fade_s));
  const limits = { lead_min: lo, tail_min: lo, lead_max: Math.max(lo, Math.min(PICTURE.lead, room.lead_max_s)), tail_max: Math.max(lo, Math.min(PICTURE.tail, room.tail_max_s)) };
  const lead = Math.min(Math.max(s.lead_s, limits.lead_min), limits.lead_max);
  const tail = Math.min(Math.max(s.tail_s, limits.tail_min), limits.tail_max);
  if (blocked)
    return { ...EXPORT_VIEW, status: "blocked", blocked_reason: blocked, settings: s, effective: null, limits: null, music: null, cameras: [], room_camera_id: null, last_export: null, done: false, chapters: null, crowd: null, colour: { on: false, reference_id: null, cameras: [] } };
  return {
    ...EXPORT_VIEW,
    status: "ready",
    blocked_reason: null,
    settings: s,
    effective: { lead_s: lead, tail_s: tail, start: M0 - lead, end: M1 + tail, lead_clamped: lead !== s.lead_s, tail_clamped: tail !== s.tail_s },
    limits,
    music: [M0, M1],
    cameras: CAMS,
    room_camera_id: roomId,
    last_export: exported,
    done: !!exported,
    chapters,
    crowd: { at: M0 + 30, drop_name: "Drop 1" },
    colour,
    ...extra,
  };
}

/** GOPRO 1's one recording starts 50 s into the master: master 90 s is its 40 s. */
const PROJECT = project({
  cameras: [cam("GOPRO 1", [rec("r1", { duration_s: 3000 })], "c1"), cam("GOPRO 2", [rec("r2", { duration_s: 3000 })], "c2"), cam("Phone", [rec("r3")], "c3")],
  sync: { r1: { ...sync("ok"), offset_s: 50 }, r2: { ...sync("ok"), offset_s: 95 }, r3: { ...sync("ok"), offset_s: 0 } },
});

const fakePlayer = () => ({ prime: vi.fn(), start: vi.fn<AuditionPlayer["start"]>().mockResolvedValue(undefined), stop: vi.fn(), position: () => null, header: () => null, onEnded: vi.fn(), dispose: vi.fn() });
let player: ReturnType<typeof fakePlayer>;
const onPlay = vi.fn();
const onHear = vi.fn();
let shown = PROJECT;
let previewing: "intro" | "outro" | null = null;
let soundVersion = "";

function Harness() {
  const exp = useExport("p1");
  return <ExportScreen project={shown} exp={exp} now={() => now()} onPlay={onPlay} playing={previewing} onHear={onHear} soundVersion={soundVersion} player={player} />;
}
const tree = () => (
  <MemoryRouter>
    <ToastProvider>
      <Harness />
    </ToastProvider>
  </MemoryRouter>
);

/**
 * Straight after a render: the settings have loaded (the panel's heading is there before them, over gray bars), and so
 * has what the panel reads once it has them (the mic distance, the video's settings).
 */
async function settingsHere() {
  await quiet();
  expect(screen.getByRole("heading", { name: /^(Export|Full video)$/ })).toBeInTheDocument();
  expect(panel().querySelector(".skeleton")).toBeNull();
}

async function mount(s: Partial<ExportSettings> = {}) {
  state = { ...DEFAULTS, ...s };
  const r = render(tree());
  await settingsHere();
  return r;
}

const panel = () => screen.getByRole("region", { name: "Export" });
/** opens a setting's row, if it isn't the open one */
const row = (name: string) => {
  const b = within(panel()).getByRole("button", { name });
  if (b.getAttribute("aria-expanded") !== "true") fireEvent.click(b);
  return b;
};
/** a file for an editor: in the bar's menu */
const more = () => within(panel()).getByRole("button", { name: "For an editor" });
const editorFile = (name: string) => {
  fireEvent.click(more());
  fireEvent.click(within(panel()).getByRole("menuitem", { name: new RegExp(`^${name}`) }));
};
const group = (name: string) => within(panel()).getByRole("group", { name });
const radio = (end: string, name: string) => within(group(end)).getByRole("radio", { name });
const chosen = (end: string) => within(group(end)).getAllByRole("radio").find((r) => r.getAttribute("aria-checked") === "true");

beforeEach(() => {
  vi.resetAllMocks();
  forgetExportPicks();
  vi.mocked(exportsApi.list).mockResolvedValue({ paused: false, items: [] });
  vi.mocked(exportsApi.reveal).mockResolvedValue(undefined as never);
  exported = null;
  blocked = null;
  chapters = null;
  colour = { on: false, reference_id: "c1", cameras: [] };
  CAMS = ALL_CAMS;
  a.getExport.mockImplementation(async () => viewOf(state));
  a.patchExport.mockImplementation(async (_id, body) => {
    state = { ...state, ...body };
    return viewOf(state);
  });
  vi.mocked(videoApi.get).mockImplementation(async () => videoView(state.video ?? {}));
  a.revealExport.mockResolvedValue(undefined);
  a.getPremiere.mockResolvedValue({ installed: true, name: "Adobe Premiere Pro 2026" });
  a.openInPremiere.mockResolvedValue(undefined);
  vi.mocked(getMicDelay).mockImplementation(async (_p, cam) => ({ camera_id: cam, delay_ms: null, distance_m: null, windows: [], reason: "The lights don't follow the music clearly enough to measure." }));
  player = fakePlayer();
  previewing = null;
  soundVersion = "";
  shown = PROJECT;
  a.waveform.mockResolvedValue({ peaks: [] } as never);
});

describe("Export panel: a row per setting", () => {
  it("each says what it is set to; Video starts open, and one is open at a time", async () => {
    chapters = { lines: [], text: "", ok: true, notes: [] };
    extra = {
      saves: { folder: "/x", source: "project", missing: false, name: "SET 012", default_name: "SET 012" },
      rate: { source: "29.97", value: "29.97", cameras: ["29.97"], mixed: false, uneven: false, choices: [] },
    };
    try {
      await mount({ crowd_level: "low", posters: false });
      const said = [...panel().querySelectorAll<HTMLElement>(".ui-sum")].map((s) => `${s.querySelector(".ui-sum-title")!.textContent}: ${s.querySelector(".ui-sum-value")?.textContent}`);
      expect(said).toEqual([
        "Video: YouTube 4K", "Start and end: 1:25 – 31:52", "Sound: Auto · low crowd", "Fades: Standard", "Loudness: Off", "Watermark: Off", "Color: As it was filmed",
        "YouTube text: 0 chapters", "Poster: None", "File name: SET 012", "Editor's files: 29.97 fps",
      ]);
      const open = () => within(panel()).getAllByRole("button").filter((b) => b.className === "ui-sum-hit" && b.getAttribute("aria-expanded") === "true").map((b) => b.textContent);
      expect(open()).toEqual(["VideoYouTube 4K"]);
      row("Loudness");
      expect(open()).toEqual(["LoudnessOff"]);
    } finally {
      extra = {};
    }
  });

  it("only the presets made for the shape show: Shorts, Reels and TikTok come with 9:16", async () => {
    await mount();
    await within(panel()).findByRole("radio", { name: "YouTube 4K" });
    expect(within(panel()).queryByRole("radio", { name: "TikTok" })).toBeNull();
    fireEvent.click(within(panel()).getByRole("radio", { name: "9:16" }));
    fireEvent.click(await within(panel()).findByRole("radio", { name: "TikTok" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { video: { ...SET_PRESETS[3].recipe, shape: "9:16" } }));
    await waitFor(() => expect(row("Video")).toHaveAccessibleDescription("TikTok · 9:16"));
  });

  it("a video this Mac can't make says so with its row closed", async () => {
    vi.mocked(videoApi.get).mockImplementation(async () => videoView({}, { off: "4K needs HEVC or ProRes on this Mac" }));
    await mount();
    row("Fades");
    expect(within(panel()).getByRole("button", { name: "Video" })).toHaveAccessibleDescription("Can't be saved like this");
  });

  it("the watermark goes on from its row, with the way to its size and place", async () => {
    vi.mocked(videoApi.get).mockImplementation(async () => videoView(state.video ?? {}, { last_watermark: { file: "m.png", name: "logo.png", width: 100, height: 100, on: false, opacity: 100, places: {} } as never }));
    await mount();
    row("Watermark");
    fireEvent.click(within(panel()).getByRole("switch", { name: "Watermark" }));
    await waitFor(() => expect(within(panel()).getByRole("button", { name: "Watermark" })).toHaveAccessibleDescription("On"));
    expect(within(panel()).getByText("On the full set. Clips have their own.")).toBeInTheDocument();
    expect(within(panel()).getByRole("button", { name: "Size and place" })).toBeInTheDocument();
  });
});

describe("Export panel: start and end", () => {
  it("shows the title, and each end as a row of presets in whole seconds from the music", async () => {
    await mount({ tail_s: 10 });
    row("Start and end");
    expect(panel()).not.toHaveTextContent("drag the handles"); // the heading's tip says it
    expect(chosen("Before")).toHaveTextContent("15 s");
    expect(chosen("After")).toHaveTextContent("10 s");
    expect(within(group("Before")).queryByText("before the music")).toBeNull();
    expect(within(group("After")).getAllByRole("radio").map((r) => r.textContent)).toEqual(["0 s", "5 s", "10 s", "15 s", "30 s"]);
  });

  it("a preset sends whole seconds; one past the limits is disabled and says why in its tooltip", async () => {
    await mount({ lead_s: 19, tail_s: 2, picture_fade_s: 1.5 });
    row("Start and end");
    const start = group("Before");
    // 19 s isn't a preset: it shows as a choice of its own
    expect(chosen("Before")).toHaveTextContent("19 s");
    fireEvent.click(radio("Before", "10 s"));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { lead_s: 10 }));
    await waitFor(() => expect(chosen("Before")).toHaveTextContent("10 s"));
    expect(within(start).queryByRole("radio", { name: "19 s" })).toBeNull();
    // 20 s is as far back as any camera has picture (GOPRO 1, the room, reaches 20 s too)
    expect(radio("Before", "30 s")).toBeDisabled();
    // the 1.5 s picture fade needs 2 s: the end can't go below that
    expect(radio("After", "0 s")).toBeDisabled();
    // the reason is on the screen: a button that is off shows no tooltip
    expect(within(group("After")).getByText("The fades need at least 2 s.")).toBeInTheDocument();
    expect(within(group("After")).getByRole("radiogroup")).toHaveAccessibleDescription(/The fades need at least 2 s\./);
  });

  it("says when an end stopped early because the room camera's sound starts later", async () => {
    await mount({ room_camera_id: "c2" });
    row("Start and end");
    expect(chosen("Before")).toHaveTextContent("9 s");
    expect(within(group("Before")).getByText("GOPRO 2's sound starts later: the start moved to 9 s before the music.")).toBeInTheDocument();
    expect(radio("Before", "10 s")).toBeDisabled();
    expect(radio("Before", "10 s")).toHaveAttribute("title", "GOPRO 2's sound starts later: the start moved to 9 s before the music.");
  });

  it("when the start can't move either way, each ruled-out preset says why for its own direction", async () => {
    // a 9 s picture fade needs 9 s before the music; GOPRO 2's sound reaches only 9 s back
    await mount({ room_camera_id: "c2", picture_fade_s: 9 });
    row("Start and end");
    expect(chosen("Before")).toHaveTextContent("9 s");
    expect(radio("Before", "5 s")).toBeDisabled();
    expect(radio("Before", "5 s")).toHaveAttribute("title", "The fades need at least 9 s.");
    expect(radio("Before", "10 s")).toBeDisabled();
    expect(radio("Before", "10 s")).toHaveAttribute("title", "GOPRO 2's sound starts later: the start moved to 9 s before the music.");
  });
});

describe("Export panel: room sound", () => {
  it("each camera is a choice that says how far its sound reaches; a camera with no sound is disabled with the reason", async () => {
    await mount();
    row("Sound");
    const room = within(panel()).getByRole("radiogroup", { name: "Room mic" });
    expect(within(room).getByRole("radio", { name: "GOPRO 1" })).toHaveAttribute("title", "sound from 20 s before to 12 s after the music");
    // nothing chosen: Auto, which says the camera it picks
    expect(within(room).getByRole("radio", { name: "Auto" })).toHaveAttribute("aria-checked", "true");
    expect(within(room).getByRole("radio", { name: "Auto" })).toHaveAccessibleDescription(/^Picks GOPRO 1/);
    const phone = within(room).getByRole("radio", { name: "Phone" });
    expect(phone).toBeDisabled();
    expect(phone).toHaveAttribute("title", "No sound");
    fireEvent.click(within(room).getByRole("radio", { name: "GOPRO 2" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { room_camera_id: "c2" }));
    await waitFor(() => expect(within(room).getByRole("radio", { name: "GOPRO 2" })).toHaveAttribute("aria-checked", "true"));
  });

  it("Hear it plays the room camera's own sound for the 10 s before the music", async () => {
    await mount();
    row("Sound");
    fireEvent.click(within(panel()).getByRole("button", { name: "Hear it" }));
    expect(player.prime).toHaveBeenCalled();
    // GOPRO 1's recording starts at master 50 s: master 90–100 s is its 40–50 s
    expect(player.start).toHaveBeenCalledWith(expect.objectContaining({ masterUrl: api.audioUrl("p1", "r1", 40, 50), cameraUrl: null, loop: false }));
    const stop = await within(panel()).findByRole("button", { name: "Stop" });
    fireEvent.click(stop);
    expect(player.stop).toHaveBeenCalled();
    expect(within(panel()).getByRole("button", { name: "Hear it" })).toBeInTheDocument();
  });

  it("Hear it and the intro / outro never play at once: each stops the other", async () => {
    const r = await mount();
    row("Sound");
    fireEvent.click(within(panel()).getByRole("button", { name: "Hear it" }));
    expect(onHear).toHaveBeenCalledTimes(1); // the screen stops a playing intro / outro
    await within(panel()).findByRole("button", { name: "Stop" });
    player.stop.mockClear();
    previewing = "intro"; // Play the intro started
    r.rerender(tree());
    expect(player.stop).toHaveBeenCalled();
    expect(within(panel()).getByRole("button", { name: "Hear it" })).toBeInTheDocument();
  });

  it.each([[" ", "Space"], ["k", "KeyK"], ["Escape", "Escape"]])("%s stops Hear it, and the set does not start over it", async (key, code) => {
    await mount();
    row("Sound");
    fireEvent.click(within(panel()).getByRole("button", { name: "Hear it" }));
    await within(panel()).findByRole("button", { name: "Stop" });
    const set = vi.fn();
    window.addEventListener("keydown", set);
    fireEvent.keyDown(document.body, { key, code });
    expect(player.stop).toHaveBeenCalled();
    expect(within(panel()).getByRole("button", { name: "Hear it" })).toBeInTheDocument();
    expect(set).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key, code });
    expect(set).toHaveBeenCalledTimes(1); // nothing is heard now: the key is the screen's again
    window.removeEventListener("keydown", set);
  });

  it("with no camera that has sound, Hear it is disabled and says why", async () => {
    CAMS = ALL_CAMS.map((c) => ({ ...c, has_sound: false, lead_max_s: 0, tail_max_s: 0 }));
    await mount();
    row("Sound");
    const hear = within(panel()).getByRole("button", { name: "Hear it" });
    await waitFor(() => expect(hear).toHaveAccessibleDescription("No camera has sound."));
    expect(hear).toBeDisabled();
    const room = within(panel()).getByRole("radiogroup", { name: "Room mic" });
    expect(room).toHaveAccessibleDescription("No camera has sound.");
    for (const r of within(room).getAllByRole("radio")) expect(r).toBeDisabled();
  });

  it("Hear it says so when the sound can't be played", async () => {
    player.start.mockRejectedValue(new Error("clip 404"));
    await mount();
    row("Sound");
    fireEvent.click(within(panel()).getByRole("button", { name: "Hear it" }));
    expect(await within(panel()).findByText("Couldn't play this. Check that its drive is connected, then try again.")).toBeInTheDocument();
    expect(within(panel()).getByRole("button", { name: "Hear it" })).toBeInTheDocument();
  });
});

describe("Export panel: a recorder in the room", () => {
  const H5 = {
    id: "h5", label: "H5 crowd", mic_distance_m: 0,
    channels: [{ first: 0, count: 2, label: "Mics 1–2" }, { first: 2, count: 2, label: "Mics 3–4" }],
    recordings: [rec("z1", { files: ["/s/z1.wav"], proxy_path: "/p/z1.flac", duration_s: 3000 })],
  };
  beforeEach(() => {
    shown = { ...PROJECT, room_sounds: [H5] } as typeof PROJECT;
    CAMS = [{ camera_id: "h5", label: "H5 crowd", has_sound: true, lead_max_s: 25, tail_max_s: 40, kind: "room" }, ...ALL_CAMS];
    a.patchRoom.mockResolvedValue(H5 as never);
  });
  const tiles = () => within(within(panel()).getByRole("radiogroup", { name: "Room mic" }));

  it("is the first tile after Auto, before the cameras, with no camera number", async () => {
    await mount();
    row("Sound");
    const names = tiles().getAllByRole("radio").map((r) => r.textContent ?? "");
    expect(names[1]).toContain("H5 crowd");
    expect(names[2]).toContain("GOPRO 1");
    expect(tiles().getAllByRole("radio")[1].querySelector(".cam-chip")).toBeNull();
    fireEvent.click(tiles().getAllByRole("radio")[1]);
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { room_camera_id: "h5" }));
  });

  it("chosen, it offers its mics and its distance, saved to the room sound", async () => {
    await mount({ room_camera_id: "h5" });
    row("Sound");
    fireEvent.click(within(within(panel()).getByRole("radiogroup", { name: "Channels of H5 crowd" })).getByRole("radio", { name: "Mics 3–4" }));
    await waitFor(() => expect(a.patchRoom).toHaveBeenCalledWith("p1", "h5", { audio_pair: 2 }));
    fireEvent.click(within(panel()).getByRole("radio", { name: "10 m" }));
    await waitFor(() => expect(a.patchRoom).toHaveBeenCalledWith("p1", "h5", { mic_distance_m: 10 }));
    expect(patchCameraMic).not.toHaveBeenCalled();
    expect(getMicDelay).not.toHaveBeenCalled(); // it has no picture to measure from
  });

  it("a camera chosen instead has no channels to pick", async () => {
    await mount({ room_camera_id: "c1" });
    row("Sound");
    expect(within(panel()).queryByRole("radiogroup", { name: /Channels of/ })).toBeNull();
  });
});

describe("Export panel: check the fades", () => {
  it("Watch the start and Watch the end hand over to the screen", async () => {
    await mount();
    row("Start and end");
    fireEvent.click(within(panel()).getByRole("button", { name: "Watch the start" }));
    fireEvent.click(within(panel()).getByRole("button", { name: "Watch the end" }));
    expect(onPlay.mock.calls).toEqual([["intro"], ["outro"]]);
  });

  it("preset lengths; a picture or room fade can't be longer than the start or end", async () => {
    await mount({ lead_s: 2, crossfade_s: 9.5 });
    row("Fades");
    const fades = row("Fades");
    expect(fades).toHaveAccessibleDescription("Changed");
    expect(fades.closest("h3")).toHaveAttribute("title", "Picture fade 1 s · room fade 1 s · crossfade 9.5 s");
    const fade = (name: string) => within(panel()).getByRole("radiogroup", { name });
    expect(within(fade("Picture fade")).getByRole("radio", { name: "1 s" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(within(fade("Picture fade")).getByRole("radio", { name: "2 s" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { picture_fade_s: 2 }));
    await waitFor(() => expect(within(fade("Picture fade")).getByRole("radio", { name: "2 s" })).toHaveAttribute("aria-checked", "true"));
    // the start is 2 s before the music: longer picture fades can't be chosen, and say why
    const three = within(fade("Picture fade")).getByRole("radio", { name: "3 s" });
    expect(three).toBeDisabled();
    expect(three).toHaveAttribute("title", "No longer than the time before or after the music.");
    // a length that isn't a preset still shows as the one chosen
    expect(within(fade("Crossfade")).getByRole("radio", { name: "9.5 s" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(within(fade("Crossfade")).getByRole("radio", { name: "5 s" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { crossfade_s: 5 }));
    fireEvent.click(within(panel()).getByRole("button", { name: "Reset lengths" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { picture_fade_s: 1, room_fade_s: 1, crossfade_s: 2 }));
    await waitFor(() => expect(within(panel()).queryByRole("button", { name: "Reset lengths" })).toBeNull());
    // no − / + steppers (a "YouTube −14" label is a name, not a stepper)
    expect(within(panel()).queryAllByRole("button", { name: /^[−+]$/ })).toHaveLength(0);
  });
});

describe("Export panel: export", () => {
  it("Save is the one accent button; the editors' files are in a menu beside it", async () => {
    await mount();
    const accent = panel().querySelectorAll(".btn.primary");
    expect(accent).toHaveLength(1);
    expect(accent[0]).toHaveTextContent("Save the full video");
    fireEvent.click(more());
    expect(within(panel()).getAllByRole("menuitem").map((m) => m.textContent)).toEqual([expect.stringMatching(/^Export to Premiere/), expect.stringMatching(/^Resolve \/ Final Cut/)]);
  });

  const ANSWER = {
    path: FILE,
    warnings: ["GOPRO 2's files are offline: Premiere will ask you to find them."],
    sequence: { width: 3840, height: 2160, fps: 29.97, duration_s: 2024.4 },
    markers: { songs: 15, drops: 23 },
  };
  const exportNow = async () => {
    a.exportPremiere.mockImplementation(async () => {
      exported = { path: FILE, at: "2026-11-18T21:40:00", fingerprint: "f" };
      return ANSWER;
    });
    await mount();
    editorFile("Export to Premiere");
    return within(panel()).findByRole("group", { name: "Export result" });
  };
  /** the facts list as "label: value" lines */
  const facts = (box: HTMLElement) => [...box.querySelectorAll(".ui-row")].map((f) => `${f.querySelector(".ui-row-label")!.textContent}: ${f.querySelector(".ui-row-value")!.textContent}`);

  it("with Premiere on this Mac: Exported, the file, Open in Premiere, Show in Finder, the facts and a toast", async () => {
    const box = await exportNow();
    expect(within(box).getByRole("status")).toHaveTextContent("Exported");
    expect(within(box).getByRole("status")).toHaveClass("ok-text");
    expect(within(box).getByText("SET 012 full set 2026-11-18 2140.xml")).toHaveClass("file-name");
    const open = within(box).getByRole("button", { name: "Open in Premiere" });
    expect(open).not.toHaveClass("primary");
    expect(open).toHaveAttribute("title", "Open in Adobe Premiere Pro 2026");
    expect(within(box).getByRole("button", { name: "Show in Finder" })).not.toHaveClass("primary");
    expect(facts(box)).toEqual(["Sequence: 4K · 33:44", "Markers: 15 songs, 23 drops"]);
    expect(box).not.toHaveTextContent("use Import in Premiere's File menu");
    expect(within(panel()).getByText("GOPRO 2's files are offline: Premiere will ask you to find them.")).toBeInTheDocument();
    expect(await screen.findByText("Exported: SET 012 full set 2026-11-18 2140.xml")).toBeInTheDocument();
    // the panel's one accent is still the video
    const accent = panel().querySelectorAll(".btn.primary");
    expect(accent).toHaveLength(1);
    expect(accent[0]).toHaveTextContent("Save the full video");
  });

  it("Open in Premiere asks the engine to open the file; Show in Finder reveals it", async () => {
    const box = await exportNow();
    fireEvent.click(within(box).getByRole("button", { name: "Open in Premiere" }));
    expect(a.openInPremiere).toHaveBeenCalledWith("p1", FILE);
    fireEvent.click(within(box).getByRole("button", { name: "Show in Finder" }));
    expect(a.revealExport).toHaveBeenCalledWith("p1", FILE);
  });

  it("Premiere gone since the panel asked: a toast, and the hand-off falls back to Show in Finder", async () => {
    a.openInPremiere.mockRejectedValue(new ApiError(409, "premiere_not_found", "Premiere Pro isn't installed on this Mac."));
    const box = await exportNow();
    fireEvent.click(within(box).getByRole("button", { name: "Open in Premiere" }));
    expect(await screen.findByText("Premiere isn't on this Mac now. Show the file in Finder instead.")).toBeInTheDocument();
    expect(within(box).queryByRole("button", { name: "Open in Premiere" })).toBeNull();
    expect(within(box).getByRole("button", { name: "Show in Finder" })).toBeEnabled();
  });

  it("without Premiere: Exported, the file, Show in Finder, and how to import it on the editing Mac", async () => {
    a.getPremiere.mockResolvedValue({ installed: false, name: null });
    const box = await exportNow();
    expect(within(box).getByRole("status")).toHaveTextContent("Exported");
    expect(within(box).getByText("SET 012 full set 2026-11-18 2140.xml")).toHaveClass("file-name");
    expect(within(box).queryByRole("button", { name: "Open in Premiere" })).toBeNull();
    const finder = within(box).getByRole("button", { name: "Show in Finder" });
    expect(finder).not.toHaveClass("primary");
    expect(box).toHaveTextContent("On the editing Mac, use Import in Premiere's File menu and pick this file.");
    expect(box.querySelector(".ui-row")).toBeNull();
    const accent = panel().querySelectorAll(".btn.primary");
    expect(accent).toHaveLength(1);
    expect(accent[0]).toHaveTextContent("Save the full video");
    fireEvent.click(finder);
    expect(a.revealExport).toHaveBeenCalledWith("p1", FILE);
  });

  it("an engine that can't say whether Premiere is here reads as not installed", async () => {
    a.getPremiere.mockRejectedValue(new ApiError(0, "network", "Failed to fetch"));
    const box = await exportNow();
    expect(within(box).getByRole("button", { name: "Show in Finder" })).toBeInTheDocument();
    expect(panel().querySelectorAll(".btn.primary")).toHaveLength(1);
  });

  it("Export waits while a change is saving: the button is disabled until the engine has it", async () => {
    let answer!: () => void;
    a.patchExport.mockImplementation(
      (_id, body) =>
        new Promise((r) => {
          answer = () => {
            state = { ...state, ...body };
            r(viewOf(state));
          };
        }),
    );
    await mount();
    row("Start and end");
    fireEvent.click(radio("Before", "10 s"));
    await waitFor(() => expect(more()).toBeDisabled());
    expect(a.exportPremiere).not.toHaveBeenCalled();
    await act(async () => answer());
    await waitFor(() => expect(more()).toBeEnabled());
  });

  it("a refused export says what to do, in plain words", async () => {
    a.exportPremiere.mockRejectedValue(new ApiError(409, "edit_stale", "edit is stale"));
    await mount();
    editorFile("Export to Premiere");
    expect(await within(panel()).findByText("Your cut is out of date. Update it on Cuts, then export.")).toBeInTheDocument();
  });

  it("an export that fails for another reason says so plainly, with the engine's words under Details", async () => {
    a.exportPremiere.mockRejectedValue(new ApiError(500, "write_failed", "No space left on device"));
    await mount();
    editorFile("Export to Premiere");
    const line = await within(panel()).findByText("Couldn't export. Try again.");
    const box = line.closest(".notice") as HTMLElement;
    expect(within(box).getByText("Details")).toBeInTheDocument();
    expect(box.querySelector("details pre")).toHaveTextContent("write_failed: No space left on device");
  });

  it("an export that can't reach the engine says so, with no Details", async () => {
    a.exportPremiere.mockRejectedValue(new ApiError(0, "network", "Failed to fetch"));
    await mount();
    editorFile("Export to Premiere");
    const line = await within(panel()).findByText("BoothSync isn't responding. Try again in a moment.");
    expect(line.closest(".notice")!.querySelector("details")).toBeNull();
  });

  it("a refused change says so plainly, with the engine's words under Details; no_sound is the engine's own sentence", async () => {
    await mount();
    row("Start and end");
    a.patchExport.mockRejectedValueOnce(new ApiError(400, "invalid_body", "lead_s: Input should be less than or equal to 600"));
    fireEvent.click(radio("Before", "10 s"));
    const line = await within(panel()).findByText("Couldn't save that change. Try again.");
    const box = line.closest(".export-error") as HTMLElement;
    expect(box.querySelector("details pre")).toHaveTextContent("invalid_body: lead_s: Input should be less than or equal to 600");
    a.patchExport.mockRejectedValueOnce(new ApiError(400, "no_sound", "Phone has no sound, so it cannot be the room sound."));
    fireEvent.click(radio("Before", "10 s"));
    const ns = await within(panel()).findByText("Phone has no sound, so it cannot be the room sound.");
    expect(ns.closest(".export-error")!.querySelector("details")).toBeNull();
  });

  it("before a cut exists: Make your cut first, with a link to Cuts, and nothing to export", async () => {
    blocked = "no_edit";
    await mount();
    expect(await within(panel()).findByRole("heading", { name: "Make your cut first" })).toBeInTheDocument();
    expect(within(panel()).getByRole("link", { name: "Go to Cuts" })).toHaveAttribute("href", "/p/p1/cuts");
    expect(within(panel()).queryByRole("button", { name: "More" })).toBeNull();
    expect(panel().querySelectorAll(".btn.primary")).toHaveLength(0);
  });

  describe("no camera in time with the music", () => {
    const sound = { kind: "render", project_id: "p1", target: "audio", message: "", error: null };
    const live = (jobs: Job[]) => <JobsContext.Provider value={jobs}>{tree()}</JobsContext.Provider>;
    beforeEach(() => {
      blocked = "no_synced_camera";
    });
    afterEach(() => {
      shown = PROJECT;
    });

    it("says to sync one, once, with the one white button, and still saves the sound; nothing about video", async () => {
      vi.mocked(startRender).mockResolvedValue({ ...sound, id: "s1", status: "queued", progress: 0 } as Job);
      state = { ...DEFAULTS };
      const r = render(live([]));
      await settingsHere();
      expect(await within(panel()).findByRole("heading", { name: "Sync a camera first" })).toBeInTheDocument();
      expect(within(panel()).getByRole("link", { name: "Go to Sync" })).toHaveAttribute("href", "/p/p1/sync");
      expect(panel().querySelectorAll(".btn.primary")).toHaveLength(1);
      expect(within(panel()).getAllByRole("button").map((b) => b.textContent).filter((t) => /Save|Export|Resolve/.test(t!))).toEqual(["Save WAV", "Save M4A", "Save MP3"]);
      expect(within(panel()).queryByText("Editor's frame rate")).toBeNull();
      fireEvent.click(within(panel()).getByRole("radio", { name: "Standard" }));
      await waitFor(() => expect(a.patchExport).toHaveBeenCalledWith("p1", { mp3_quality: "standard" }));
      const wav = () => within(panel()).getByRole("button", { name: "Save WAV" });
      await waitFor(() => expect(wav()).toBeEnabled());
      fireEvent.click(wav());
      await waitFor(() => expect(startRender).toHaveBeenCalledWith("p1", { audio: "wav", exists: "ask" }));
      r.rerender(live([{ ...sound, id: "s1", status: "running", progress: 0.4 } as Job]));
      expect(await within(panel()).findByRole("progressbar")).toHaveAttribute("aria-valuenow", "40");
      expect(wav()).toBeDisabled();
      vi.mocked(renderResult).mockResolvedValue({ path: "/e/SET 012.wav", seconds: 9, encoder: "", frames: 0, notes: [] });
      r.rerender(live([{ ...sound, id: "s1", status: "done", progress: 1 } as Job]));
      expect(await within(panel()).findByRole("button", { name: "Show in Finder" })).toBeInTheDocument();
      expect(panel().querySelectorAll(".btn.primary")).toHaveLength(1);
    });

    it("no camera at all: says to add one, with the way to Import, over the same sound", async () => {
      shown = { ...PROJECT, cameras: [] };
      await mount();
      expect(await within(panel()).findByRole("heading", { name: "Add a camera first" })).toBeInTheDocument();
      expect(within(panel()).getByRole("link", { name: "Go to Import" })).toHaveAttribute("href", "/p/p1/import");
      expect(within(panel()).getByRole("button", { name: "Save MP3" })).toBeEnabled();
      expect(panel().querySelectorAll(".btn.primary")).toHaveLength(1);
    });

    it("a name that is taken is asked about, and what went wrong is said", async () => {
      vi.mocked(startRender).mockRejectedValueOnce(new ApiError(409, "file_exists", "", undefined, { name: "SET 012.wav", original: false })).mockRejectedValueOnce(new ApiError(409, "no_room", "This needs about 2 GB free while it saves, and that disk has 1.0 GB."));
      await mount();
      fireEvent.click(await within(panel()).findByRole("button", { name: "Save WAV" }));
      fireEvent.click(await within(panel()).findByRole("button", { name: "Keep both" }));
      await waitFor(() => expect(startRender).toHaveBeenLastCalledWith("p1", { audio: "wav", exists: "both" }));
      expect(await within(panel()).findByText(/This needs about 2 GB free/)).toBeInTheDocument();
      expect(within(panel()).queryByRole("button", { name: "Keep both" })).toBeNull();
    });

    it("BoothSync not answering: the sound waits, and says so", async () => {
      engine.lost = true;
      try {
        await mount();
        expect(await within(panel()).findByRole("button", { name: "Save WAV" })).toBeDisabled();
        expect(within(panel()).getByRole("status")).toBeInTheDocument();
      } finally {
        engine.lost = false;
      }
    });
  });

  it("after an earlier export that still matches: the hand-off shows, without this session's warnings or facts", async () => {
    exported = { path: FILE, at: "2026-11-18T21:40:00", fingerprint: "f" };
    await mount();
    await act(async () => {});
    const box = within(panel()).getByRole("group", { name: "Export result" });
    expect(box).toHaveTextContent("Exported");
    expect(box).toHaveTextContent("SET 012 full set 2026-11-18 2140.xml");
    expect(within(box).getByRole("button", { name: "Open in Premiere" })).toBeInTheDocument();
    expect(box.querySelector(".ui-row")).toBeNull();
    expect(more()).not.toHaveClass("primary");
    expect(panel().querySelectorAll(".btn.primary")).toHaveLength(1);
  });
});

describe("Export panel: YouTube chapters", () => {
  const FEW = "YouTube needs at least 3 chapters to show them. Split the set into songs on the song map (Drops step) first.";
  const LINES: ChapterLine[] = [
    { frame: 0, seconds: 0, time: "0:00", title: "Opening", song_index: 0, named: true },
    { frame: 8760, seconds: 292, time: "4:52", title: "Song 2", song_index: 1, named: false },
    { frame: 21000, seconds: 700, time: "11:40", title: "Last One", song_index: 2, named: true },
  ];
  const TEXT = "0:00 Opening\n4:52 Song 2\n11:40 Last One\n";
  let writeText: ReturnType<typeof vi.fn>;
  const onRename = vi.fn();
  let renameOff: string | null = null;

  function ChaptersHarness() {
    const exp = useExport("p1");
    return <ExportScreen project={PROJECT} exp={exp} player={player} onRenameSong={onRename} renameOff={renameOff} />;
  }
  async function mountChapters() {
    state = { ...DEFAULTS };
    render(
      <MemoryRouter>
        <ToastProvider>
          <ChaptersHarness />
        </ToastProvider>
      </MemoryRouter>,
    );
    await settingsHere();
    row("YouTube text");
    return screen.findByRole("list", { name: "YouTube chapters" });
  }
  const section = () => panel().querySelector(".export-chapters") as HTMLElement;

  beforeEach(() => {
    chapters = { lines: LINES, text: TEXT, ok: true, notes: [] };
    renameOff = null;
    onRename.mockReset();
    writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  });

  it("shows the chapters list in order with times and names", async () => {
    const list = await mountChapters();
    expect(within(section()).getByRole("heading", { name: "YouTube chapters" })).toBeInTheDocument();
    expect(section()).toHaveTextContent("For your YouTube description. Times count from the video's Start.");
    const items = within(list).getAllByRole("listitem");
    expect(items.map((li) => li.querySelector(".t-data")!.textContent)).toEqual(["0:00", "4:52", "11:40"]);
    expect(within(list).getByRole("textbox", { name: "Chapter at 0:00 name" })).toHaveValue("Opening");
    const unnamed = within(list).getByRole("textbox", { name: "Chapter at 4:52 name" });
    expect(unnamed).toHaveValue("");
    expect(unnamed).toHaveAttribute("placeholder", "Song 2");
    expect(within(list).getByRole("textbox", { name: "Chapter at 11:40 name" })).toHaveValue("Last One");
    // after the fades, before the buttons
    const check = within(panel()).getByRole("button", { name: "Fades" });
    expect(check.compareDocumentPosition(section()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const go = more();
    expect(section().compareDocumentPosition(go) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows the first three, then Show N more; the help is the heading's tooltip", async () => {
    chapters = {
      lines: [...LINES, { frame: 30000, seconds: 1000, time: "16:40", title: "Fourth", song_index: 3, named: true }, { frame: 36000, seconds: 1200, time: "20:00", title: "Fifth", song_index: 4, named: true }],
      text: TEXT,
      ok: true,
      notes: [],
    };
    const list = await mountChapters();
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    expect(within(section()).getByRole("heading", { name: "YouTube chapters" })).toHaveAttribute("title", "For your YouTube description. Times count from the video's Start.");
    fireEvent.click(within(section()).getByRole("button", { name: "Show 2 more" }));
    expect(within(list).getAllByRole("listitem")).toHaveLength(5);
    fireEvent.click(within(section()).getByRole("button", { name: "Show fewer" }));
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
  });

  it("Copy puts the exact text on the clipboard and says so", async () => {
    await mountChapters();
    fireEvent.click(within(section()).getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith(TEXT);
    expect(await screen.findByText("Chapters copied")).toBeInTheDocument();
  });

  it("a refused clipboard says to copy by hand", async () => {
    writeText.mockRejectedValue(new Error("NotAllowedError"));
    await mountChapters();
    fireEvent.click(within(section()).getByRole("button", { name: "Copy" }));
    expect(await screen.findByText("Couldn't copy. Select the list and copy it.")).toBeInTheDocument();
    const box = within(section()).getByRole("textbox", { name: "YouTube chapters text" }) as HTMLTextAreaElement;
    expect(box.tagName).toBe("TEXTAREA");
    expect(box).toHaveAttribute("readonly");
    expect(box).toHaveValue(TEXT);
    expect(box).toHaveFocus();
    expect(box.selectionStart).toBe(0);
    expect(box.selectionEnd).toBe(TEXT.length);
    // a later Copy that works puts it away
    writeText.mockResolvedValue(undefined);
    fireEvent.click(within(section()).getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(within(section()).queryByRole("textbox", { name: "YouTube chapters text" })).toBeNull());
  });

  it("renaming a chapter runs the song map's rename", async () => {
    const list = await mountChapters();
    const field = within(list).getByRole("textbox", { name: "Chapter at 4:52 name" });
    fireEvent.change(field, { target: { value: "Closer" } });
    fireEvent.blur(field);
    expect(onRename).toHaveBeenCalledWith(1, "Closer");
    // ↵ saves too; Esc puts the saved name back and saves nothing
    const first = within(list).getByRole("textbox", { name: "Chapter at 0:00 name" });
    fireEvent.change(first, { target: { value: "Intro" } });
    fireEvent.keyDown(first, { key: "Enter" });
    expect(onRename).toHaveBeenLastCalledWith(0, "Intro");
    const last = within(list).getByRole("textbox", { name: "Chapter at 11:40 name" });
    fireEvent.change(last, { target: { value: "Nope" } });
    fireEvent.keyDown(last, { key: "Escape" });
    expect(last).toHaveValue("Last One");
    expect(onRename).toHaveBeenCalledTimes(2);
  });

  it("a blank name goes back to Song N: the rename is sent with an empty name", async () => {
    chapters = { ...chapters!, lines: LINES.map((l) => (l.song_index === 1 ? { ...l, title: "Closer", named: true } : l)) };
    const list = await mountChapters();
    const field = within(list).getByRole("textbox", { name: "Chapter at 4:52 name" });
    await waitFor(() => expect(field).toHaveValue("Closer"));
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.blur(field);
    await waitFor(() => expect(onRename).toHaveBeenCalledWith(1, ""));
  });

  it("while renames can't run, the names are disabled with the reason", async () => {
    renameOff = "Reconnecting…";
    const list = await mountChapters();
    const reason = within(section()).getByText("Reconnecting…");
    for (const f of within(list).getAllByRole("textbox")) {
      expect(f).toBeDisabled();
      expect(f).toHaveAttribute("aria-describedby", reason.id);
    }
    expect(within(section()).getByRole("button", { name: "Copy" })).toBeEnabled();
  });

  it("one chapter shows the few note; Copy still works", async () => {
    chapters = { lines: [LINES[0]], text: "0:00 Opening\n", ok: false, notes: [FEW] };
    await mountChapters();
    const note = within(section()).getByText(FEW);
    expect(note).toHaveClass("t-caption");
    fireEvent.click(within(section()).getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith("0:00 Opening\n");
    expect(await screen.findByText("Chapters copied")).toBeInTheDocument();
  });

  it("no chapters in the view: no section", async () => {
    chapters = null;
    await mount();
    await act(async () => {});
    expect(panel().querySelector(".export-chapters")).toBeNull();
  });

  it("after export the hand-off has a YouTube row whose Copy puts the same text on the clipboard", async () => {
    a.exportPremiere.mockImplementation(async () => {
      exported = { path: FILE, at: "2026-11-18T21:40:00", fingerprint: "f" };
      return { path: FILE, warnings: [], chapters_path: FILE.replace(".xml", " YouTube chapters.txt"), markers: { songs: 3, drops: 1 } };
    });
    await mountChapters();
    editorFile("Export to Premiere");
    const box = await within(panel()).findByRole("group", { name: "Export result" });
    expect(box).toHaveTextContent("Markers3 songs, 1 drop");
    expect(box).toHaveTextContent("YouTube chapters");
    const copy = within(box).getByRole("button", { name: "Copy YouTube chapters" });
    expect(copy).not.toHaveClass("primary");
    fireEvent.click(copy);
    expect(writeText).toHaveBeenCalledWith(TEXT);
    expect(await screen.findByText("Chapters copied")).toBeInTheDocument();
    expect(panel().querySelectorAll(".btn.primary")).toHaveLength(1);
  });

  it("a refused Copy from the hand-off opens the list's text box", async () => {
    writeText.mockRejectedValue(new Error("NotAllowedError"));
    exported = { path: FILE, at: "2026-11-18T21:40:00", fingerprint: "f" };
    await mountChapters();
    row("Poster");
    const box = await within(panel()).findByRole("group", { name: "Export result" });
    fireEvent.click(within(box).getByRole("button", { name: "Copy YouTube chapters" }));
    expect(await within(section()).findByRole("textbox", { name: "YouTube chapters text" })).toHaveValue(TEXT);
    expect(within(section()).getByRole("textbox", { name: "YouTube chapters text" })).toHaveFocus();
    expect(row("YouTube text")).toHaveAttribute("aria-expanded", "true");
  });

  it("without chapters the hand-off has no YouTube row", async () => {
    exported = { path: FILE, at: "2026-11-18T21:40:00", fingerprint: "f" };
    chapters = null;
    await mount();
    const box = await within(panel()).findByRole("group", { name: "Export result" });
    expect(box).not.toHaveTextContent("YouTube");
    expect(within(box).queryByRole("button", { name: "Copy YouTube chapters" })).toBeNull();
  });

  it("Copy is not accent: the panel still has one primary", async () => {
    await mountChapters();
    expect(within(section()).getByRole("button", { name: "Copy" })).not.toHaveClass("primary");
    const accent = panel().querySelectorAll(".btn.primary");
    expect(accent).toHaveLength(1);
    expect(accent[0]).toHaveTextContent("Save the full video");
  });
});

describe("Export panel: crowd under the music", () => {
  it("is Off by default; a level is sent as crowd_level and Hear the crowd plays the engine's mix at the first drop", async () => {
    await mount();
    row("Sound");
    const levels = within(panel()).getByRole("radiogroup", { name: "Crowd under the music" });
    expect(within(levels).getByRole("radio", { name: "Off" })).toHaveAttribute("aria-checked", "true");
    const hear = within(panel()).getByRole("button", { name: "Hear the crowd at Drop 1" });
    expect(hear).toBeDisabled();
    expect(within(panel()).getByText("Only your music, no crowd.")).toBeInTheDocument();
    fireEvent.click(within(levels).getByRole("radio", { name: "Medium" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { crowd_level: "medium" }));
    await waitFor(() => expect(within(panel()).getByText("12 dB under the music.")).toBeInTheDocument());
    fireEvent.click(within(panel()).getByRole("button", { name: "Hear the crowd at Drop 1" }));
    await waitFor(() => expect(player.start).toHaveBeenCalledWith(expect.objectContaining({ masterUrl: "/api/projects/p1/export/preview?which=crowd", cameraUrl: null, loop: false })));
    expect(within(panel()).getByRole("button", { name: "Stop" })).toBeInTheDocument();
  });
});

it("Hear asks for the mix as it is now, not the one heard before a change", async () => {
  soundVersion = "low";
  const r = await mount({ crowd_level: "low" });
  row("Sound");
  const hear = () => fireEvent.click(within(panel()).getByRole("button", { name: "Hear the crowd at Drop 1" }));
  hear();
  fireEvent.click(await within(panel()).findByRole("button", { name: "Stop" }));
  soundVersion = "high";
  r.rerender(tree());
  hear();
  expect(player.start.mock.calls.map(([s]) => s.version)).toEqual(["low", "high"]);
});

describe("Export panel: color", () => {
  it("is one line and the way to the Color step", async () => {
    colour = { on: true, reference_id: "c2", cameras: [] };
    await mount();
    row("Color");
    expect(within(panel()).getByText("Cameras matched")).toBeInTheDocument();
    expect(within(panel()).getByRole("link", { name: "Go to Color" })).toHaveAttribute("href", "/p/p1/colour");
    expect(within(panel()).queryByRole("switch", { name: "Match camera color" })).toBeNull();
  });
});

describe("Export panel: the crowd's level", () => {
  it("Off / Low / Medium / High with no slider; a level saved earlier shows as its own option, checked", async () => {
    await mount({ crowd_level: "medium" });
    row("Sound");
    expect(within(panel()).queryByRole("slider")).toBeNull();
    const levels = () => within(panel()).getByRole("radiogroup", { name: "Crowd under the music" });
    expect(within(levels()).getByRole("radio", { name: "Medium" })).toHaveAttribute("aria-checked", "true");
    cleanup();
    await mount({ crowd_level: "custom", crowd_custom_db: -21 });
    row("Sound");
    expect(within(levels()).getByRole("radio", { name: "Custom" })).toHaveAttribute("aria-checked", "true");
    expect(within(panel()).getByText("Custom · 21 dB under the music.")).toHaveClass("sr-only");
  });
});

describe("Export panel: where the music starts and ends", () => {
  it("off: both buttons say why, on the screen", async () => {
    state = { ...DEFAULTS };
    function Off() {
      const exp = useExport("p1");
      return <ExportScreen project={PROJECT} exp={exp} player={player} music={{ duration: 2025, edited: { start: false, end: false }, now: () => 0, set: vi.fn(), off: "The song map isn't ready" }} />;
    }
    render(
      <MemoryRouter>
        <ToastProvider>
          <Off />
        </ToastProvider>
      </MemoryRouter>,
    );
    await settingsHere();
    row("Start and end");
    const start = await screen.findByRole("button", { name: "Start at playhead" });
    expect(start).toBeDisabled();
    expect(start).toHaveAccessibleDescription("The song map isn't ready");
    expect(within(panel()).getByText("The song map isn't ready")).not.toHaveClass("sr-only");
  });

  it("shows the music's span; Start / End at playhead move an edge; ⋯ moves it to the master's edge, or back", async () => {
    const set = vi.fn();
    state = { ...DEFAULTS };
    function WithMusic({ edited }: { edited: boolean }) {
      const exp = useExport("p1");
      return (
        <ExportScreen
          project={PROJECT}
          exp={exp}
          player={player}
          music={{ duration: 2025, edited: { start: edited, end: false }, now: () => 5.4, set, off: null }}
        />
      );
    }
    const { unmount } = render(
      <MemoryRouter>
        <ToastProvider>
          <WithMusic edited={false} />
        </ToastProvider>
      </MemoryRouter>,
    );
    await settingsHere();
    row("Start and end");
    expect(within(panel()).getByText("1:40 – 31:40")).toBeInTheDocument();
    expect(within(panel()).queryByRole("button", { name: "Change" })).toBeNull();
    fireEvent.click(within(panel()).getByRole("button", { name: "Start at playhead" }));
    expect(set).toHaveBeenLastCalledWith("start", 5.4);
    fireEvent.click(within(panel()).getByRole("button", { name: "End at playhead" }));
    expect(set).toHaveBeenLastCalledWith("end", 5.4);
    fireEvent.click(within(panel()).getByRole("button", { name: "Music actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Music starts at the start of the file/ }));
    expect(set).toHaveBeenLastCalledWith("start", 0);
    fireEvent.click(within(panel()).getByRole("button", { name: "Music actions" }));
    expect(screen.getByRole("menuitem", { name: /Music ends at the end of the file/ })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Back to what BoothSync found/ })).toBeNull();
    unmount();
    render(
      <MemoryRouter>
        <ToastProvider>
          <WithMusic edited={true} />
        </ToastProvider>
      </MemoryRouter>,
    );
    await settingsHere();
    row("Start and end");
    expect(within(panel()).getByText("1:40 – 31:40")).toHaveAttribute("title", "Set by you");
    fireEvent.click(within(panel()).getByRole("button", { name: "Music actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Back to what BoothSync found/ }));
    expect(set).toHaveBeenLastCalledWith("start", null);
    await quiet();
  });
});

// ---- the newer sound controls and outputs (engine api/export_features.py) ----

const mic = (camera_id: string, label: string, score: number, why: string[], auto = false): RoomMic => ({
  camera_id, label, measured: true, score, coverage: 1, clipped: 0, rumble: 0, level_swing_db: 0, parts: {}, why, auto,
});

describe("Export panel: room mic", () => {
  it("an Auto tile and each camera's tile carry one short reason line; Auto sends null", async () => {
    a.getExport.mockImplementation(async () => ({ ...viewOf(state), room_mics: [mic("c2", "GOPRO 2", 0.9, [], true), mic("c1", "GOPRO 1", 0.6, ["Wind or handling rumble"])] }));
    a.patchExport.mockImplementation(async (_id, body) => {
      state = { ...state, ...body };
      return { ...viewOf(state), room_mics: [mic("c2", "GOPRO 2", 0.9, [], true), mic("c1", "GOPRO 1", 0.6, ["Wind or handling rumble"])] };
    });
    await mount({ room_camera_id: "c1" });
    row("Sound");
    const room = within(panel()).getByRole("radiogroup", { name: "Room mic" });
    expect(within(room).getAllByRole("radio").map((r) => r.querySelector(".ui-tile-name")?.textContent)).toEqual(["Auto", "GOPRO 1", "GOPRO 2", "Phone"]);
    expect(within(room).getByRole("radio", { name: "Auto" })).toHaveAccessibleDescription(/^Picks GOPRO 2/);
    expect(within(room).getByRole("radio", { name: "GOPRO 1" })).toHaveAccessibleDescription(/^Some rumble/);
    expect(within(room).getByRole("radio", { name: "GOPRO 2" })).toHaveAccessibleDescription(/^Clean, steady sound/);
    expect(within(room).getByRole("radio", { name: "Phone" })).toHaveAccessibleDescription(/^No sound/);
    expect(within(room).getByRole("radio", { name: "GOPRO 1" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(within(room).getByRole("radio", { name: "Auto" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { room_camera_id: null }));
  });

  it("the room camera's mic distance is presets; the engine's estimate is one more button", async () => {
    vi.mocked(getMicDelay).mockResolvedValue({ camera_id: "c1", delay_ms: 41, distance_m: 14.2, windows: [], reason: null });
    vi.mocked(patchCameraMic).mockResolvedValue(PROJECT.cameras[0]);
    await mount();
    row("Sound");
    const dist = within(panel()).getByRole("radiogroup", { name: "GOPRO 1's mic distance" });
    expect(within(dist).getAllByRole("radio").map((r) => r.textContent)).toEqual(["0 m", "5 m", "10 m", "20 m"]);
    expect(within(dist).getByRole("radio", { name: "0 m" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(within(dist).getByRole("radio", { name: "10 m" }));
    expect(patchCameraMic).toHaveBeenLastCalledWith("p1", "c1", 10);
    fireEvent.click(await within(panel()).findByRole("button", { name: "Use our estimate, 14 m" }));
    expect(patchCameraMic).toHaveBeenLastCalledWith("p1", "c1", 14);
    // the saved value that isn't a preset shows as its own option
    await waitFor(() => expect(within(dist).getByRole("radio", { name: "14 m" })).toHaveAttribute("aria-checked", "true"));
    expect(within(panel()).queryByRole("button", { name: /^Use our estimate/ })).toBeNull();
  });

  it("a mic distance that didn't save goes back and says so", async () => {
    vi.mocked(patchCameraMic).mockRejectedValue(new ApiError(400, "invalid_body", "bad"));
    await mount();
    row("Sound");
    const dist = within(panel()).getByRole("radiogroup", { name: "GOPRO 1's mic distance" });
    fireEvent.click(within(dist).getByRole("radio", { name: "5 m" }));
    expect(await within(panel()).findByText("Couldn't save the mic distance. Try again.")).toBeInTheDocument();
    expect(within(dist).getByRole("radio", { name: "0 m" })).toHaveAttribute("aria-checked", "true");
  });
});

describe("Export panel: crowd shaping and loudness", () => {
  it("Remove the PA and Ride the music show only while the crowd is on; Subtract / Filter only while removing", async () => {
    await mount();
    row("Sound");
    expect(within(panel()).queryByRole("switch", { name: "Remove the PA" })).toBeNull();
    expect(within(panel()).queryByRole("switch", { name: "Ride the music" })).toBeNull();
    fireEvent.click(within(panel()).getByRole("radio", { name: "Low" }));
    const pa = await within(panel()).findByRole("switch", { name: "Remove the PA" });
    expect(pa).toHaveAttribute("aria-checked", "true");
    const how = within(panel()).getByRole("radiogroup", { name: "How to remove the PA" });
    expect(within(how).getByRole("radio", { name: "Subtract" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(within(how).getByRole("radio", { name: "Filter" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { crowd_pa_method: "high_pass" }));
    fireEvent.click(within(panel()).getByRole("switch", { name: "Ride the music" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { crowd_ride: false }));
    fireEvent.click(pa);
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { crowd_remove_pa: false }));
    await waitFor(() => expect(within(panel()).queryByRole("radiogroup", { name: "How to remove the PA" })).toBeNull());
  });

  it("Loudness is Off / YouTube / Custom; Custom's value is presets, never a stepper", async () => {
    await mount();
    row("Loudness");
    const loud = within(panel()).getByRole("radiogroup", { name: "Loudness" });
    expect(within(loud).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Off", "YouTube", "Custom"]);
    fireEvent.click(within(loud).getByRole("radio", { name: "Custom" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { loudness: "custom" }));
    const lufs = await within(panel()).findByRole("radiogroup", { name: "Loudness level" });
    expect(within(lufs).getAllByRole("radio").map((r) => r.textContent)).toEqual(["−16", "−14", "−12", "−9"]);
    fireEvent.click(within(lufs).getByRole("radio", { name: "−9" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { loudness_custom_lufs: -9 }));
    expect(within(panel()).queryByRole("spinbutton")).toBeNull();
  });

  it("Measure the mix says how loud it is in words, the figures in its tooltip", async () => {
    vi.mocked(getLoudness).mockResolvedValue({ target: -14, measured_lufs: -18.24, measured_true_peak_db: -0.8, trim_db: 4.2, lufs: -14, true_peak_db: -1, peak_limited: false });
    await mount();
    row("Loudness");
    fireEvent.click(within(panel()).getByRole("button", { name: "Measure the mix" }));
    const line = await within(panel()).findByText("Now quieter than YouTube");
    expect(line.closest("p")).toHaveAttribute("title", "Now −18.2 LUFS, loudest moment −0.8 dB.");
  });
});

describe("Export panel: progress and the clipping fix", () => {
  const PEAK_WARN = "The master and the crowd together can peak at about +2.0 dB. Lower the mix by 3.0 dB in Premiere (or pick a lower crowd level) so it doesn't clip.";

  it("while an export runs, the foot says the step and a bar shows how far it is", async () => {
    let finish: (r: ExportResult) => void = () => {};
    a.exportPremiere.mockImplementation(() => new Promise((res) => (finish = res)));
    vi.mocked(getExportProgress).mockResolvedValue({ running: true, step: "Crowd sound", progress: 0.42 });
    await mount({ crowd_level: "medium" });
    editorFile("Export to Premiere");
    const bar = await within(panel()).findByRole("progressbar", { name: "Export" });
    expect(bar).toHaveAttribute("aria-valuenow", "42");
    expect(within(panel()).getByText("Crowd sound…")).toHaveAttribute("role", "status");
    expect(more()).toBeDisabled();
    exported = { path: FILE, at: "2026-11-18T21:40:00", fingerprint: "f" };
    finish({ path: FILE, warnings: [] } as unknown as ExportResult);
    await waitFor(() => expect(within(panel()).queryByRole("progressbar", { name: "Export" })).toBeNull());
  });

  it("a clipping warning has one button, Lower 3 dB: it sets Loudness to a target 3 dB under the mix and measures again", async () => {
    a.exportPremiere.mockImplementation(async () => {
      exported = { path: FILE, at: "2026-11-18T21:40:00", fingerprint: "f" };
      return { path: FILE, warnings: [PEAK_WARN] } as unknown as ExportResult;
    });
    vi.mocked(getLoudness).mockResolvedValue({ target: -14, measured_lufs: -10.4, measured_true_peak_db: 1.8, trim_db: -3.6, lufs: -14, true_peak_db: -1.8, peak_limited: false });
    await mount({ crowd_level: "high" });
    editorFile("Export to Premiere");
    const warns = await within(panel()).findByRole("list", { name: "Warnings" });
    expect(within(warns).getByText("The music and crowd are too loud together")).toBeInTheDocument();
    fireEvent.click(within(warns).getByRole("button", { name: "Lower the mix" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { loudness: "custom", loudness_custom_lufs: -14 }));
    // measured again with the new trim, and the warning says what is left to do
    await waitFor(() => expect(getLoudness).toHaveBeenCalledTimes(2));
    expect(await within(panel()).findByText("Mix lowered. Export again.")).toBeInTheDocument();
    expect(within(panel()).queryByRole("button", { name: "Lower the mix" })).toBeNull();
  });
});

describe("Export panel: extras and other outputs", () => {
  it("Sequence per song, Multicam sequence and Poster frames are switches", async () => {
    await mount();
    row("Editor's files");
    expect(within(panel()).getByRole("switch", { name: "Poster frames" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(within(panel()).getByRole("switch", { name: "Sequence per song" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { song_sequences: true }));
    fireEvent.click(within(panel()).getByRole("switch", { name: "Multicam sequence" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { multicam_sequence: true }));
  });

  it("the video is a preset, with what it comes to; one changed can go back", async () => {
    await mount();
    const presets = await within(panel()).findByRole("radiogroup", { name: "Video preset" });
    expect(within(presets).getAllByRole("radio").map((r) => r.textContent)).toEqual(["YouTube 4K4K · H.264", "YouTube 1080p1080p · H.264", "ProRes masterFull size · 422 HQ"]);
    expect(within(presets).getByRole("radio", { name: "YouTube 4K" })).toBeChecked();
    expect(within(panel()).getByText("About 15 GB, 25 min to save")).toBeInTheDocument();
    expect(within(panel()).getByText("3840 × 2160 · 29.97 · H.264 · 45 Mbps · MP4")).toBeInTheDocument();
    fireEvent.click(within(presets).getByRole("radio", { name: "ProRes master" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { video: SET_PRESETS[2].recipe }));
    cleanup();
    await mount({ video: { ...RECIPE, fps: "24" } });
    expect(await within(panel()).findByText("YouTube 4K, changed")).toBeInTheDocument();
    expect(within(within(panel()).getByRole("radiogroup", { name: "Video preset" })).queryByRole("radio", { checked: true })).toBeNull();
    fireEvent.click(within(panel()).getByRole("button", { name: "Back to YouTube 4K" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { video: RECIPE }));
  });

  it("what this Mac can't make and what the platform won't take are said beside it", async () => {
    vi.mocked(videoApi.get).mockImplementation(async () => videoView({}, { off: "4K needs HEVC or ProRes on this Mac", warnings: ["Facebook takes 4 GB at most."], notes: ["Motion can stutter at 24."] }));
    await mount();
    expect(await within(panel()).findByRole("alert")).toHaveTextContent("4K needs HEVC or ProRes on this Mac");
    expect(within(panel()).getByText("Facebook takes 4 GB at most.")).toBeInTheDocument();
    expect(within(panel()).getByText("Motion can stutter at 24.")).toBeInTheDocument();
  });

  it("the sound on its own", async () => {
    vi.mocked(startRender).mockResolvedValue({ id: "s1", kind: "render", project_id: "p1", target: "audio", status: "queued", progress: 0, message: "", error: null } as Job);
    await mount();
    row("File name");
    fireEvent.click(within(panel()).getByRole("button", { name: "Save M4A" }));
    await waitFor(() => expect(startRender).toHaveBeenCalledWith("p1", { audio: "m4a", exists: "ask" }));
  });

  it("after an export: the written files fold under Also saved, each with Show in Finder; the crowd line only with the crowd on", async () => {
    a.exportPremiere.mockImplementation(async () => {
      exported = { path: FILE, at: "2026-11-18T21:40:00", fingerprint: "f" };
      return {
        path: FILE,
        warnings: [
          "The master and the crowd together can peak at about +1.3 dB. Lower the mix by 2.3 dB in Premiere (or pick a lower crowd level) so it doesn't clip.",
          "GOPRO 2's sound could not be read, so the crowd was left out.",
          "2 held frames' pictures couldn't be saved, so the picture is empty there. Look for \"No footage here\" markers in Premiere.",
        ],
        files: { tracklist: "/x/SET full set tracklist.txt", srt: "/x/SET full set songs.srt", vtt: "/x/SET full set songs.vtt", markers: "/x/SET full set markers.csv", posters: ["/x/p/01 Song.jpg", "/x/p/02 Song.jpg"] },
      };
    });
    await mount({ crowd_level: "low" });
    editorFile("Export to Premiere");
    expect(within(panel()).getByText("Making the crowd sound…")).toHaveAttribute("role", "status");
    const fold = await within(panel()).findByRole("button", { name: /Also saved/ });
    expect(fold).toHaveTextContent("4 files · 2 posters");
    fireEvent.click(fold);
    const list = within(panel()).getByRole("list", { name: "Also saved" });
    expect(within(list).getAllByRole("listitem").map((li) => li.querySelector(".saved-files-name")!.textContent)).toEqual(["Tracklist", "Captions .srt", "Captions .vtt", "Markers .csv", "2 posters"]);
    fireEvent.click(within(list).getByRole("button", { name: "Show Markers .csv in Finder" }));
    expect(a.revealExport).toHaveBeenLastCalledWith("p1", "/x/SET full set markers.csv");
    expect(within(panel()).getByText("Keep the crowd folder with this file.")).toBeInTheDocument();
    // the warnings, one short line each; the engine's words stay for screen readers
    const warns = within(panel()).getByRole("list", { name: "Warnings" });
    expect(within(warns).getByText("The music and crowd are too loud together")).toBeInTheDocument();
    expect(within(warns).getByText("Can't read GOPRO 2's sound: no crowd")).toBeInTheDocument();
    expect(within(warns).getByText("2 held frames are empty")).toBeInTheDocument();
    expect(within(warns).getByText(/Lower the mix by 2.3 dB in Premiere/)).toHaveClass("sr-only");
  });

  it("without the crowd there is no crowd folder line", async () => {
    a.exportPremiere.mockImplementation(async () => {
      exported = { path: FILE, at: "2026-11-18T21:40:00", fingerprint: "f" };
      return { path: FILE, warnings: [], files: { tracklist: "/x/t.txt" } };
    });
    await mount();
    editorFile("Export to Premiere");
    await within(panel()).findByRole("button", { name: /Also saved/ });
    expect(within(panel()).queryByText("Keep the crowd folder with this file.")).toBeNull();
  });

  it("Resolve / Final Cut writes an FCPXML and says where", async () => {
    vi.mocked(exportFcpxml).mockImplementation(async () => {
      extra = { last_editor: { path: "/x/SET full set 2026-11-22 1530.fcpxml", at: "2026-11-22T15:30:00", fingerprint: "f" }, editor_done: true };
      return { path: "/x/SET full set 2026-11-22 1530.fcpxml", sequences: ["SET full set"], warnings: [] };
    });
    await mount();
    editorFile("Resolve / Final Cut");
    expect(exportFcpxml).toHaveBeenCalledWith("p1", undefined, "ask");
    const box = await within(panel()).findByRole("group", { name: "Export result" });
    expect(box).toHaveTextContent("ExportedSET full set 2026-11-22 1530.fcpxml");
    expect(box).toHaveTextContent("In Resolve: File, Import, Timeline.");
    expect(box).toHaveTextContent("In Final Cut: File, Import, XML.");
    fireEvent.click(within(box).getByRole("button", { name: "Show in Finder" }));
    expect(a.revealExport).toHaveBeenLastCalledWith("p1", "/x/SET full set 2026-11-22 1530.fcpxml");
    extra = {};
  });

  it("the foot shows one card, for the file written last", async () => {
    let minute = 10;
    const at = () => `2026-11-18T21:${minute++}:00`;
    a.exportPremiere.mockImplementation(async () => {
      exported = { path: "/x/SET 012.xml", at: at(), fingerprint: "f" };
      return { path: "/x/SET 012.xml", warnings: ["Only in Premiere."] } as never;
    });
    vi.mocked(exportFcpxml).mockImplementation(async () => {
      extra = { last_editor: { path: "/x/SET 012.fcpxml", at: at(), fingerprint: "f" }, editor_done: true };
      return { path: "/x/SET 012.fcpxml", sequences: ["SET"], warnings: ["Only in Resolve."] };
    });
    await mount();
    const card = () => within(panel()).getByRole("group", { name: "Export result" });
    editorFile("Export to Premiere");
    await waitFor(() => expect(card()).toHaveTextContent("SET 012.xml"));
    editorFile("Resolve / Final Cut");
    await waitFor(() => expect(card()).toHaveTextContent("SET 012.fcpxml"));
    expect(within(panel()).queryByRole("button", { name: "Open in Premiere" })).toBeNull();
    expect(within(panel()).queryByText("Only in Premiere.")).toBeNull();
    expect(within(panel()).getByText("Only in Resolve.")).toBeInTheDocument();
    editorFile("Export to Premiere");
    await waitFor(() => expect(card()).toHaveTextContent("SET 012.xml"));
    expect(within(panel()).queryByText("Only in Resolve.")).toBeNull();
    extra = {};
  });

  it.each([
    ["Save the full video", () => vi.mocked(startBatch), "SET 012.mp4"],
    ["Resolve / Final Cut", () => vi.mocked(exportFcpxml), "SET 012.fcpxml"],
  ])("%s: a file with that name asks first, and the answer goes with the same export", async (name, call, file) => {
    call().mockReset();
    call().mockRejectedValue(new ApiError(409, "file_exists", "", undefined, { name: file, original: false }));
    await mount();
    const go = () => (name === "Save the full video" ? fireEvent.click(within(panel()).getByRole("button", { name })) : editorFile(name));
    go();
    const box = await within(panel()).findByRole("alert");
    expect(box).toHaveTextContent(file);
    fireEvent.click(within(box).getByRole("button", { name: "Cancel" }));
    expect(within(panel()).queryByRole("alert")).toBeNull();
    expect(call()).toHaveBeenCalledTimes(1);
    for (const [answer, exists] of [["Keep both", "both"], ["Replace it", "replace"]]) {
      go();
      fireEvent.click(within(await within(panel()).findByRole("alert")).getByRole("button", { name: answer }));
      await waitFor(() => expect(call().mock.lastCall!.includes(exists as never) || JSON.stringify(call().mock.lastCall).includes(exists)).toBe(true));
      const again = within(panel()).queryByRole("alert");
      if (again) fireEvent.click(within(again).getByRole("button", { name: "Cancel" }));
    }
  });
});

describe("Export panel: the file, the poster, the description, the frame rate and MP3", () => {
  const LONG = "/Users/dj/Movies/Night Crew Media/Clients/Harbor.FM/2026/Winter sessions/Full sets for YouTube";
  const taken = (original = false) => new ApiError(409, "file_exists", "", undefined, { name: "SET 012.xml", original });
  beforeEach(() => {
    extra = {
      saves: { folder: LONG, source: "picked", missing: false, name: "SET 012", default_name: "SET 012" },
      rate: { source: "29.97", value: "29.97", cameras: ["29.97"], mixed: false, uneven: false, choices: [{ id: "24", rate: "23.976", ok: true }, { id: "25", rate: "25", ok: true }, { id: "30", rate: "29.97", ok: true }, { id: "50", rate: "50", ok: false }, { id: "60", rate: "59.94", ok: false }] },
      description: { text: "SET 012\n\n0:00 Intro\n\n@me", note: "@me", length: 24, max: 5000 },
      artist: "Nova Reed",
    };
    return () => {
      extra = {};
    };
  });

  it("the name and the folder are kept with the project; a long folder keeps both its ends", async () => {
    await mount();
    row("File name");
    await act(async () => {}); // the field's own effects first
    const name = within(panel()).getByRole("textbox", { name: "Name" });
    fireEvent.change(name, { target: { value: "Winter set" } });
    fireEvent.blur(name);
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { file_name: "Winter set" }));
    const line = within(panel()).getByTitle(LONG);
    expect(line.textContent).toMatch(/^~\/Movies.*….*Full sets for YouTube$/);
    a.pick.mockResolvedValue({ paths: ["/Volumes/T7/out"] });
    fireEvent.click(within(panel()).getByRole("button", { name: "Change the folder" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { folder: "/Volumes/T7/out" }));
    fireEvent.click(within(panel()).getByRole("button", { name: "Back to the usual folder" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { folder: null }));
  });

  it("without a folder picker the path can be pasted; closing the picker changes nothing", async () => {
    await mount();
    row("File name");
    a.pick.mockResolvedValue({ paths: [] });
    fireEvent.click(within(panel()).getByRole("button", { name: "Change the folder" }));
    await waitFor(() => expect(within(panel()).getByRole("button", { name: "Change the folder" })).toBeEnabled());
    expect(a.patchExport).not.toHaveBeenCalled();
    a.pick.mockRejectedValue(new ApiError(501, "picker_unavailable"));
    fireEvent.click(within(panel()).getByRole("button", { name: "Change the folder" }));
    fireEvent.change(await within(panel()).findByRole("textbox", { name: "Folder" }), { target: { value: "'/Volumes/T7/out'" } });
    fireEvent.click(within(panel()).getByRole("button", { name: "Use" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { folder: "/Volumes/T7/out" }));
  });

  it("a name that is taken is asked about: nothing is replaced on its own", async () => {
    a.exportPremiere.mockRejectedValueOnce(taken()).mockResolvedValue({ path: "/x/SET 012.xml", warnings: [] });
    await mount();
    editorFile("Export to Premiere");
    const ask = await within(panel()).findByRole("alert");
    expect(ask).toHaveTextContent("A file with this name is already there.");
    expect(ask).toHaveTextContent("SET 012.xml");
    expect(a.exportPremiere).toHaveBeenCalledTimes(1);
    expect(a.exportPremiere).toHaveBeenLastCalledWith("p1", "ask");
    expect(within(ask).getByRole("button", { name: "Replace it" })).toHaveClass("danger"); // the old file goes
    fireEvent.click(within(ask).getByRole("button", { name: "Replace it" }));
    await waitFor(() => expect(a.exportPremiere).toHaveBeenLastCalledWith("p1", "replace"));
    await waitFor(() => expect(within(panel()).queryByText("A file with this name is already there.")).toBeNull());
  });

  it("a recording can't be replaced; the MP4 asks too", async () => {
    vi.mocked(startBatch).mockRejectedValueOnce(taken(true)).mockResolvedValue({ batch: "b", ids: ["e"] });
    await mount();
    fireEvent.click(within(panel()).getByRole("button", { name: "Save the full video" }));
    const ask = await within(panel()).findByRole("alert");
    expect(within(ask).queryByRole("button", { name: "Replace it" })).toBeNull();
    fireEvent.click(within(ask).getByRole("button", { name: "Keep both" }));
    await waitFor(() => expect(startBatch).toHaveBeenLastCalledWith("p1", { full_set: true, clip_ids: [], exists: "both" }));
  });

  it("the poster is the picture at the playhead, only inside the video", async () => {
    let t = 5000;
    now = () => t;
    await mount();
    row("Poster");
    const use = within(panel()).getByRole("button", { name: "Use this frame" });
    fireEvent.click(use);
    expect(await screen.findByText("Move the playhead into the video first.")).toBeInTheDocument();
    expect(a.patchExport).not.toHaveBeenCalled();
    t = 423.4567;
    fireEvent.click(use);
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { poster_t: 423.457 }));
    const pic = await within(panel()).findByRole("img", { name: /^Poster at/ });
    expect(pic.getAttribute("src")).toContain("t=423.457");
    vi.mocked(savePoster).mockResolvedValue({ path: "/x/SET 012 poster.jpg" });
    fireEvent.click(within(panel()).getByRole("button", { name: "Save picture" }));
    expect(await within(panel()).findByRole("button", { name: "Saved SET 012 poster.jpg, show in Finder" })).toBeInTheDocument();
    fireEvent.click(within(panel()).getByRole("button", { name: "Remove poster" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { poster_t: null }));
    now = () => 0;
  });

  it("the description is copied whole, keeps your own lines and saves as a text file", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await mount();
    row("YouTube text");
    fireEvent.click(within(panel()).getByRole("button", { name: "Copy the description" }));
    expect(writeText).toHaveBeenCalledWith("SET 012\n\n0:00 Intro\n\n@me");
    const note = within(panel()).getByRole("textbox", { name: "Your links and credits" });
    fireEvent.change(note, { target: { value: "@me and @you" } });
    fireEvent.blur(note);
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { description_note: "@me and @you" }));
    vi.mocked(saveDescription).mockResolvedValue({ path: "/x/SET 012 description.txt" });
    fireEvent.click(within(panel()).getByRole("button", { name: "Save as a text file" }));
    expect(await within(panel()).findByRole("button", { name: "Saved SET 012 description.txt, show in Finder" })).toBeInTheDocument();
    Reflect.deleteProperty(navigator, "clipboard");
  });

  it("frame rates the cameras can't fill are off; mixed cameras are said", async () => {
    extra.rate = { ...extra.rate!, mixed: true, cameras: ["29.97", "59.94"] };
    await mount();
    row("Editor's files");
    const group = within(panel()).getByRole("radiogroup", { name: "Editor's frame rate" });
    expect(within(group).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Same", "24", "25", "30", "50", "60"]);
    expect(within(group).getByRole("radio", { name: "Same" })).toBeChecked();
    expect(within(group).getByRole("radio", { name: "60" })).toBeDisabled();
    expect(within(panel()).getByText("Your cameras film at 29.97 and 59.94.")).toBeInTheDocument();
    fireEvent.click(within(group).getByRole("radio", { name: "24" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { fps: "24" }));
  });

  it("with the engine away nothing can be saved, and the reason is there; Copy still works", async () => {
    engine.lost = true;
    try {
      await mount();
      const reason = within(panel()).getByText("Reconnecting…");
      for (const name of ["For an editor", "Save the full video"]) {
        const b = within(panel()).getByRole("button", { name });
        expect(b).toBeDisabled();
        expect(b).toHaveAttribute("aria-describedby", reason.id);
      }
      row("File name");
      for (const name of ["Save WAV", "Save M4A", "Save MP3", "Change the folder"]) expect(within(panel()).getByRole("button", { name })).toBeDisabled();
      row("Poster");
      expect(within(panel()).getByRole("button", { name: "Use this frame" })).toBeDisabled();
      row("YouTube text");
      expect(within(panel()).getByRole("button", { name: "Copy the description" })).toBeEnabled();
    } finally {
      engine.lost = false;
    }
  });

  it("an MP3 with its quality and artist", async () => {
    vi.mocked(startRender).mockResolvedValue({ id: "s2", kind: "render", project_id: "p1", target: "audio", status: "queued", progress: 0, message: "", error: null } as Job);
    await mount();
    row("File name");
    fireEvent.click(within(within(panel()).getByRole("radiogroup", { name: "MP3 quality" })).getByRole("radio", { name: "Standard" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { mp3_quality: "standard" }));
    const artist = within(panel()).getByRole("textbox", { name: "Artist" });
    expect(artist).toHaveValue("Nova Reed");
    fireEvent.change(artist, { target: { value: "Nova Reed b2b" } });
    fireEvent.blur(artist);
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { artist: "Nova Reed b2b" }));
    fireEvent.click(within(panel()).getByRole("button", { name: "Save MP3" }));
    await waitFor(() => expect(startRender).toHaveBeenLastCalledWith("p1", { audio: "mp3", exists: "ask" }));
  });
});

const CLIP = (id: string, name: string, over: Partial<Clip> = {}) =>
  ({ id, name, start: 100, end: 130, seconds: 30, in_range: true, stale: false, fade_out_s: 2, export_state: "never", last_export: null, last_video: null, thumb_key: null, strength: null, drop_t: null, ...over }) as unknown as Clip;

describe("Export: what to save", () => {
  let list: Clip[];
  const bankOf = () => ({ hook: { clips: list, status: "ready", refetch: vi.fn(async () => {}), crowd: { level: "off" }, setFadeOutMany: vi.fn(async () => true) } as unknown as ClipsHook, blocked: null, thumbColor: () => "#888" });
  let bank: ReturnType<typeof bankOf>;
  let items: ExportItem[];
  let paused = false;
  const item = (id: string, over: Partial<ExportItem> = {}): ExportItem => ({
    id, project_id: "p1", project_name: "SET 012", clip_id: id === "full" ? null : id, batch: "b1", label: id === "full" ? null : `${id} · Drop 1`, preset: null, made: {}, dest: "", file: `${id}.mp4`, bytes: 1e9, status: "waiting", error: null, error_code: null, path: null, job: null, ...over,
  });
  function WithClips() {
    const exp = useExport("p1");
    return <ExportScreen project={shown} exp={exp} player={player} clips={bank} />;
  }
  const open = async () => {
    bank = bankOf();
    state = { ...DEFAULTS };
    render(
      <MemoryRouter>
        <ToastProvider>
          <WithClips />
        </ToastProvider>
      </MemoryRouter>,
    );
    await quiet();
  };
  const tick = (name: string) => within(panel()).getByRole("checkbox", { name });
  const save = () => panel().querySelector<HTMLButtonElement>(".export-go")!;

  beforeEach(() => {
    list = [CLIP("c1", "Nova · Drop 1"), CLIP("c2", "Harbor · Drop 2"), CLIP("c3", "Late · Drop 1", { stale: true })];
    items = [];
    paused = false;
    vi.mocked(exportsApi.list).mockImplementation(async () => ({ paused, items }));
    vi.mocked(startBatch).mockImplementation(async () => {
      items = [item("c1", { status: "running", job: { id: "j1", kind: "render", project_id: "p1", target: "c1", status: "running", progress: 0.4, message: "", error: null } as Job }), item("full")];
      return { batch: "b1", ids: ["c1", "full"] };
    });
  });

  it("starts with everything that isn't saved yet; the button counts what is ticked", async () => {
    await open();
    expect(tick("Full video")).toBeChecked();
    expect(tick("Nova · Drop 1")).toBeChecked();
    expect(tick("Late · Drop 1")).toBeDisabled(); // it needs a re-cut first
    expect(save()).toHaveTextContent("Save 3 videos");
    fireEvent.click(tick("Full video"));
    expect(save()).toHaveTextContent("Save 2 clips");
    expect(within(panel()).queryByRole("region", { name: "Full video settings" })).toBeNull();
    fireEvent.click(within(panel()).getByRole("radio", { name: "None" }));
    expect(save()).toHaveTextContent(/^Save$/);
    expect(save()).toBeDisabled();
    expect(within(panel()).getByText("Tick the full video or a clip.")).toBeInTheDocument();
    fireEvent.click(tick("Full video"));
    expect(save()).toHaveTextContent("Save the full video");
    await quiet();
  });

  it("a set and clips saved already start unticked", async () => {
    a.getExport.mockImplementation(async () => ({ ...viewOf(state), video_done: true }));
    await open();
    expect(tick("Full video")).not.toBeChecked();
    expect(tick("Nova · Drop 1")).toBeChecked();
    await quiet();
  });

  it("clips chosen on Clips come ticked, and nothing else", async () => {
    pickClips("p1", ["c2"]);
    await open();
    expect(tick("Full video")).not.toBeChecked();
    expect(tick("Nova · Drop 1")).not.toBeChecked();
    expect(save()).toHaveTextContent("Save 1 clip");
    await quiet();
  });

  it("no room on the disk is said in red, with what is free", async () => {
    extra = { saves: { folder: "/x", source: "project", missing: false, name: "S", default_name: "S", free: 5e9 } };
    try {
      await open();
      expect(within(panel()).getByText(/^5(\.0)? GB free$/)).toHaveClass("danger-text");
    } finally {
      extra = {};
    }
    await quiet();
  });

  it("what can't be saved as it is set turns Save off", async () => {
    vi.mocked(videoApi.get).mockImplementation(async (_p, which) => videoView({}, which === "set" ? { off: "4K needs HEVC or ProRes on this Mac" } : {}));
    await open();
    expect(save()).toBeDisabled();
    expect(save()).toHaveAccessibleDescription("Full video: 4K needs HEVC or ProRes on this Mac");
    fireEvent.click(tick("Full video"));
    expect(save()).toBeEnabled();
    await quiet();
  });

  it("one press saves them all together, then the screen follows them: clips first, one can be tried again", async () => {
    await open();
    fireEvent.click(tick("Harbor · Drop 2"));
    fireEvent.click(save());
    await waitFor(() => expect(startBatch).toHaveBeenCalledWith("p1", { full_set: true, clip_ids: ["c1"], exists: "ask" }));
    expect(await within(panel()).findByText("Saving 1 of 2")).toBeInTheDocument();
    expect(within(panel()).getByRole("progressbar", { name: "Saving c1" })).toHaveAttribute("aria-valuenow", "40");
    expect(within(panel()).getByText("Waiting")).toBeInTheDocument();
    vi.mocked(exportsApi.remove).mockResolvedValue({ paused, items: [] });
    fireEvent.click(within(panel()).getByRole("button", { name: "Cancel all" }));
    await waitFor(() => expect(vi.mocked(exportsApi.remove).mock.calls).toEqual([["full"], ["c1"]])); // the last first
    await quiet();
  });

  it("over: what was saved, its notes, and what wasn't with Try again; then back to choosing", async () => {
    items = [item("full", { status: "failed", error: "ffmpeg exited 1" }), item("c1", { status: "done", notes: ["The file is bigger than planned."] })]; // newest first, as the engine has them
    vi.mocked(startBatch).mockResolvedValue({ batch: "b1", ids: ["c1", "full"] });
    await open();
    fireEvent.click(save());
    expect(await within(panel()).findByRole("heading", { name: "Not all saved" })).toBeInTheDocument();
    expect(within(panel()).getByText("The file is bigger than planned.")).toBeInTheDocument();
    vi.mocked(exportsApi.retry).mockResolvedValue({ paused, items });
    fireEvent.click(within(panel()).getByRole("button", { name: "Try again: Full video" }));
    expect(exportsApi.retry).toHaveBeenCalledWith("full");
    fireEvent.click(within(panel()).getByRole("button", { name: "Show in Finder" }));
    expect(exportsApi.reveal).toHaveBeenCalledWith("c1");
    fireEvent.click(within(panel()).getByRole("button", { name: "Save something else" }));
    expect(within(panel()).getByRole("heading", { name: "What to save" })).toBeInTheDocument();
    await quiet();
  });

  it("opened again while they save it shows them; left from a restart they wait for Continue", async () => {
    items = [item("c1"), item("full")];
    paused = true;
    await open();
    vi.mocked(exportsApi.goOn).mockResolvedValue({ paused: false, items });
    fireEvent.click(await within(panel()).findByRole("button", { name: "Continue" }));
    expect(exportsApi.goOn).toHaveBeenCalled();
    await quiet();
  });

  it("a refused save says what to do, and goes when what is picked changes", async () => {
    vi.mocked(startBatch).mockRejectedValue(new ApiError(409, "edit_stale", "stale"));
    await open();
    fireEvent.click(save());
    expect(await within(panel()).findByRole("alert")).toHaveTextContent(/Update it on Cuts|out of date/);
    fireEvent.click(tick("Full video"));
    await waitFor(() => expect(within(panel()).queryByRole("alert")).toBeNull());
    await quiet();
  });
});

describe("Export panel: graded clips", () => {
  const job = (over: Partial<Job>): Job => ({ id: "g1", kind: "render", project_id: "p1", target: "graded", status: "queued", progress: 0, message: "", error: null, ...over });
  let jobs: Job[];
  let onStep = true;
  // as in the app: what waits for the clips is at the top, the panel only while its step is open
  const jobsTree = () => (
    <JobsContext.Provider value={jobs}>
      <MemoryRouter>
        <ToastProvider>
          <EditorExports />
          {onStep && <Harness />}
        </ToastProvider>
      </MemoryRouter>
    </JobsContext.Provider>
  );
  const open = async (graded: { clips: number; away?: number; seconds: number; bytes: number; render_s: number }) => {
    jobs = [];
    onStep = true;
    localStorage.removeItem("boothsync:editor-wait:p1");
    state = { ...DEFAULTS, graded_clips: true };
    a.getExport.mockImplementation(async () => ({ ...viewOf(state), graded: { away: 0, ...graded } }));
    a.projectJobs.mockImplementation(async () => [job({ status: "queued" })]);
    vi.mocked(startRender).mockResolvedValue(job({}));
    const r = render(jobsTree());
    await settingsHere();
    return r;
  };
  const waiting = () => waitFor(() => expect(localStorage.getItem("boothsync:editor-wait:p1")).toContain("g1"));
  /** the clips' job changed: the screen's jobs, and the engine's own event */
  const now = (r: { rerender: (ui: React.ReactElement) => void }, over: Partial<Job>) => {
    jobs = [job(over)];
    r.rerender(jobsTree());
    act(() => engine.heard.forEach((h) => h({ type: "job", job: jobs[0] })));
  };

  it("says what they take, makes them, then exports by itself", async () => {
    const r = await open({ clips: 320, seconds: 2900, bytes: 78e9, render_s: 840 });
    row("Editor's files");
    expect(within(panel()).getByRole("switch", { name: "Graded clips" })).toHaveAttribute("aria-checked", "true");
    expect(within(panel()).getByText("About 78 GB, 14 min to make")).toBeInTheDocument();
    a.exportPremiere.mockRejectedValueOnce(new ApiError(409, "graded_first", ""));
    a.exportPremiere.mockResolvedValue({ path: FILE, warnings: ["Keep the graded clips folder with this file."], files: [] } as never);
    editorFile("Export to Premiere");
    await waitFor(() => expect(startRender).toHaveBeenCalledWith("p1", { graded: true }));
    await waiting();
    now(r, { status: "running", progress: 0.4 });
    expect(await within(panel()).findByRole("progressbar", { name: "Making graded clips" })).toHaveAttribute("aria-valuenow", "40");
    expect(a.exportPremiere).toHaveBeenCalledTimes(1);
    exported = { path: FILE, at: "2026-11-18T21:40:00Z", fingerprint: "f" };
    now(r, { status: "done", progress: 1 });
    await waitFor(() => expect(a.exportPremiere).toHaveBeenCalledTimes(2));
    expect(await within(panel()).findByText("Exported")).toBeInTheDocument();
    expect(within(panel()).queryByRole("progressbar", { name: "Making graded clips" })).toBeNull();
  });

  it("asked for a second time it says so instead of going round", async () => {
    const r = await open({ clips: 1, seconds: 3, bytes: 1e8, render_s: 2 });
    a.exportPremiere.mockRejectedValue(new ApiError(409, "graded_first", ""));
    editorFile("Export to Premiere");
    await waiting();
    now(r, { status: "done", progress: 1 });
    expect(await within(panel()).findByText("Your edit changed while its clips were made. Export again.")).toBeInTheDocument();
    expect(startRender).toHaveBeenCalledTimes(1);
  });

  it("writes the file with the panel closed, and says so", async () => {
    const r = await open({ clips: 1, seconds: 3, bytes: 1e8, render_s: 2 });
    vi.mocked(exportFcpxml).mockRejectedValueOnce(new ApiError(409, "graded_first", ""));
    vi.mocked(exportFcpxml).mockResolvedValue({ path: "/x/Set.fcpxml", warnings: [] } as never);
    editorFile("Resolve / Final Cut");
    await waiting();
    onStep = false;
    now(r, { status: "done", progress: 1 });
    expect(await screen.findByText("Exported: Set.fcpxml")).toBeInTheDocument();
    expect(exportFcpxml).toHaveBeenCalledTimes(2);
    expect(localStorage.getItem("boothsync:editor-wait:p1")).toBeNull();
  });

  it("a name that is taken is asked about: a toast with the panel closed, the question once it opens", async () => {
    const r = await open({ clips: 1, seconds: 3, bytes: 1e8, render_s: 2 });
    a.exportPremiere.mockRejectedValueOnce(new ApiError(409, "graded_first", ""));
    a.exportPremiere.mockRejectedValueOnce(new ApiError(409, "file_exists", "", undefined, { name: "Set.xml" }));
    editorFile("Export to Premiere");
    await waiting();
    onStep = false;
    now(r, { status: "done", progress: 1 });
    expect(await screen.findByRole("button", { name: "Go to Export" })).toBeInTheDocument();
    onStep = true;
    let read = () => {};
    const view = await a.getExport("p1");
    a.getExport.mockImplementation(() => new Promise((done) => (read = () => done(view))));
    r.rerender(jobsTree());
    await act(async () => {}); // the panel has the question before it has read the name and folder
    await act(async () => read());
    fireEvent.click(within(panel()).getByRole("button", { name: "Keep both" }));
    await waitFor(() => expect(a.exportPremiere).toHaveBeenLastCalledWith("p1", "both"));
  });

  it("says when footage isn't connected", async () => {
    await open({ clips: 3, away: 3, seconds: 9, bytes: 1e8, render_s: 2 });
    row("Editor's files");
    expect(within(panel()).getByText("Some footage isn't connected")).toBeInTheDocument();
  });

  it("stopped, nothing is exported; no room says so in the engine's words", async () => {
    const r = await open({ clips: 1, seconds: 3, bytes: 1e8, render_s: 2 });
    a.exportPremiere.mockRejectedValue(new ApiError(409, "graded_first", ""));
    editorFile("Export to Premiere");
    await waiting();
    now(r, { status: "cancelled" });
    expect(await within(panel()).findByText("Stopped")).toBeInTheDocument();
    expect(a.exportPremiere).toHaveBeenCalledTimes(1);
    vi.mocked(startRender).mockRejectedValueOnce(new ApiError(409, "no_room", "This needs about 78 GB free while it saves, and that disk has 9.0 GB."));
    editorFile("Export to Premiere");
    expect(await within(panel()).findByText(/that disk has 9.0 GB/)).toBeInTheDocument();
  });
});

describe("Export panel: things to look at", () => {
  it("says which Motion the editors' files can't have", async () => {
    a.getExport.mockImplementation(async () => ({ ...viewOf(state), not_carried: [{ effect: "split" as const, name: "Color split", count: 9 }] }));
    await mount({});
    expect(await within(panel()).findByText("Color split shows only in the saved MP4.")).toBeInTheDocument();
  });
  it("lists what the continuity check found; a row jumps the playhead there", async () => {
    const onJump = vi.fn();
    a.getExport.mockImplementation(async () => ({
      ...viewOf(state),
      issues: [{ kind: "held_frame" as const, t: 612.4, end: 614, text: "A still frame holds: no camera has picture.", camera_id: null }],
    }));
    function Jumping() {
      const exp = useExport("p1");
      return <ExportScreen project={PROJECT} exp={exp} player={player} onJump={onJump} />;
    }
    state = { ...DEFAULTS };
    render(
      <MemoryRouter>
        <ToastProvider>
          <Jumping />
        </ToastProvider>
      </MemoryRouter>,
    );
    await settingsHere();
    expect(await screen.findByRole("heading", { name: "1 thing to look at" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "10:12 A still frame holds: no camera has picture." }));
    expect(onJump).toHaveBeenCalledWith(612.4);
  });

  it("nothing to look at: no list", async () => {
    await mount();
    expect(screen.queryByRole("heading", { name: /things? to look at/ })).toBeNull();
  });
});

describe("Export while the music analysis isn't there", () => {
  const analysis = (v: object) => a.getAnalysis.mockResolvedValue({ job_id: "a1", progress: null, message: "", ...v } as never);
  beforeEach(() => {
    blocked = "no_analysis";
  });

  it("waits only while one is on its way", async () => {
    analysis({ status: "running", progress: 0.4 });
    await mount();
    expect(await screen.findByText("Waiting for the music analysis")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("says when it failed, and runs it again from there", async () => {
    analysis({ status: "failed", detail: "boom" });
    a.reanalyze.mockRejectedValueOnce(new ApiError(500, "internal", "x")).mockResolvedValue({} as never);
    await mount();
    expect(await screen.findByText("The music analysis failed")).toBeInTheDocument();
    expect(screen.queryByText(/Waiting for the music analysis/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't start the music analysis. Try again.");
    analysis({ status: "running", progress: 0 });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Waiting for the music analysis")).toBeInTheDocument();
    expect(a.reanalyze).toHaveBeenCalledTimes(2);
  });

  it("a canceled one isn't waited for either, and one that needs the internet says so", async () => {
    analysis({ status: "pending" });
    await mount();
    expect(await screen.findByText("The music analysis was canceled")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Re-run analysis" })).toBeEnabled();
    cleanup();
    analysis({ status: "failed", code: "model_unavailable" });
    await mount();
    expect(await screen.findByText(/Connect to the internet, then try again/)).toBeInTheDocument();
  });
});
