/**
 * The Export step's panel (Premiere export, Task 7): Start and end, Room sound with Hear it, Check the fades,
 * Fade lengths, and the one amber Export button with its result. The engine is a small fake: the settings live
 * in `state`, and each answer clamps them the way the engine does (limits from the picture and the room camera).
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Chapters, ChapterLine, ColourView, ExportSettings, ExportView, RoomCamera } from "../api/types";
import { cam, project, rec, sync } from "../test/fixtures";

vi.mock("../lib/engine", () => ({ useEngineEvents: () => {} }));
vi.mock("../api/client", async (orig) => {
  const real = await orig<typeof import("../api/client")>();
  return { ...real, api: { ...real.api, getExport: vi.fn(), patchExport: vi.fn(), patchColour: vi.fn(), exportPremiere: vi.fn(), revealExport: vi.fn() } };
});

import { api, ApiError } from "../api/client";
import { ExportPanel } from "../components/ExportPanel";
import type { AuditionPlayer } from "../lib/audition";
import { useExport } from "../lib/useExport";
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
const DEFAULTS: ExportSettings = { lead_s: 15, tail_s: 15, room_camera_id: null, crowd_level: "off", crowd_custom_db: -15, picture_fade_s: 1, room_fade_s: 1, crossfade_s: 2 };
const FILE = "/Volumes/T7/012/exports/SET 012 full set 2026-11-18 2140.xml";

let CAMS: RoomCamera[] = ALL_CAMS;
let state: ExportSettings;
let exported: { path: string; at: string; fingerprint: string } | null;
let blocked: ExportView["blocked_reason"];
let chapters: Chapters | null;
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
    return { status: "blocked", blocked_reason: blocked, settings: s, effective: null, limits: null, music: null, cameras: [], room_camera_id: null, last_export: null, done: false, chapters: null, crowd: null, colour: { on: false, reference_id: null, cameras: [] } };
  return {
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
let previewing: "intro" | "outro" | null = null;

function Harness() {
  const exp = useExport("p1");
  return <ExportPanel project={PROJECT} exp={exp} onPlay={onPlay} playing={previewing} onHear={onHear} player={player} />;
}
const tree = () => (
  <MemoryRouter>
    <ToastProvider>
      <Harness />
    </ToastProvider>
  </MemoryRouter>
);

async function mount(s: Partial<ExportSettings> = {}) {
  state = { ...DEFAULTS, ...s };
  const r = render(tree());
  await screen.findByRole("heading", { name: "Export to Premiere" });
  return r;
}

const panel = () => screen.getByRole("region", { name: "Export" });
const group = (name: string) => within(panel()).getByRole("group", { name });
const value = (name: string) => group(name).querySelector(".export-value")!.textContent;

beforeEach(() => {
  vi.resetAllMocks();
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
  a.revealExport.mockResolvedValue(undefined);
  player = fakePlayer();
  previewing = null;
});

describe("Export panel: start and end", () => {
  it("shows the title and one line, and each end in whole seconds from the music", async () => {
    await mount({ tail_s: 10 });
    expect(within(panel()).getByText("The whole set as one sequence, with your cuts, Motion and fades. Your original 4K files stay where they are.")).toBeInTheDocument();
    expect(value("Start")).toBe("15 s");
    expect(within(group("Start")).getByText("before the music")).toBeInTheDocument();
    expect(value("End")).toBe("10 s");
    expect(within(group("End")).getByText("after the music")).toBeInTheDocument();
    expect(within(panel()).getByText("Or drag the handles on the timeline.")).toBeInTheDocument();
  });

  it("− and + send whole seconds and stop at the limits, saying why", async () => {
    await mount({ lead_s: 19, tail_s: 2, picture_fade_s: 1.5 });
    const start = group("Start");
    fireEvent.click(within(start).getByRole("button", { name: "One second more" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { lead_s: 20 }));
    await waitFor(() => expect(value("Start")).toBe("20 s"));
    // 20 s is as far back as any camera has picture (GOPRO 1, the room, reaches 20 s too)
    expect(within(start).getByRole("button", { name: "One second more" })).toBeDisabled();
    expect(within(start).getByText("No camera has picture before this.")).toBeInTheDocument();
    fireEvent.click(within(start).getByRole("button", { name: "One second less" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { lead_s: 19 }));
    // the 1.5 s picture fade needs 2 s: the end can't go below that
    const end = group("End");
    const less = within(end).getByRole("button", { name: "One second less" });
    expect(less).toBeDisabled();
    expect(within(end).getByText("The fades need at least 2 s.")).toBeInTheDocument();
    expect(less).toHaveAccessibleDescription("The fades need at least 2 s.");
  });

  it("says when a handle stopped early because the room camera's sound starts later", async () => {
    await mount({ room_camera_id: "c2" });
    expect(value("Start")).toBe("9 s");
    expect(within(group("Start")).getByText("GOPRO 2's sound starts later: the start moved to 9 s before the music.")).toBeInTheDocument();
  });

  it("when the start can't move either way, each button says why for its own direction", async () => {
    // a 9 s picture fade needs 9 s before the music; GOPRO 2's sound reaches only 9 s back
    await mount({ room_camera_id: "c2", picture_fade_s: 9 });
    const start = group("Start");
    expect(value("Start")).toBe("9 s");
    const less = within(start).getByRole("button", { name: "One second less" });
    const more = within(start).getByRole("button", { name: "One second more" });
    expect(less).toBeDisabled();
    expect(more).toBeDisabled();
    expect(less).toHaveAccessibleDescription("The fades need at least 9 s.");
    expect(more).toHaveAccessibleDescription("GOPRO 2's sound starts later: the start moved to 9 s before the music.");
  });

  it("↺ 15 s shows on an end that isn't 15 s and puts it back", async () => {
    await mount({ lead_s: 12 });
    expect(within(group("End")).queryByRole("button", { name: /15 s/ })).toBeNull();
    fireEvent.click(within(group("Start")).getByRole("button", { name: "Start back to 15 s" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { lead_s: 15 }));
    await waitFor(() => expect(within(group("Start")).queryByRole("button", { name: "Start back to 15 s" })).toBeNull());
  });
});

describe("Export panel: room sound", () => {
  it("each camera is a choice that says how far its sound reaches; a camera with no sound is disabled with the reason", async () => {
    await mount();
    const room = within(panel()).getByRole("radiogroup", { name: "Room camera" });
    expect(within(room).getByRole("radio", { name: "GOPRO 1" })).toHaveAttribute("title", "sound from 20 s before to 12 s after the music");
    expect(within(room).getByRole("radio", { name: "GOPRO 1" })).toHaveAttribute("aria-checked", "true");
    const phone = within(room).getByRole("radio", { name: "Phone" });
    expect(phone).toBeDisabled();
    expect(phone).toHaveAttribute("title", "No sound");
    fireEvent.click(within(room).getByRole("radio", { name: "GOPRO 2" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { room_camera_id: "c2" }));
    await waitFor(() => expect(within(room).getByRole("radio", { name: "GOPRO 2" })).toHaveAttribute("aria-checked", "true"));
  });

  it("Hear it plays the room camera's own sound for the 10 s before the music", async () => {
    await mount();
    fireEvent.click(within(panel()).getByRole("button", { name: "▶ Hear it" }));
    expect(player.prime).toHaveBeenCalled();
    // GOPRO 1's recording starts at master 50 s: master 90–100 s is its 40–50 s
    expect(player.start).toHaveBeenCalledWith({ masterUrl: api.audioUrl("p1", "r1", 40, 50), cameraUrl: null, loop: false });
    const stop = await within(panel()).findByRole("button", { name: "■ Stop" });
    fireEvent.click(stop);
    expect(player.stop).toHaveBeenCalled();
    expect(within(panel()).getByRole("button", { name: "▶ Hear it" })).toBeInTheDocument();
  });

  it("Hear it and the intro / outro never play at once: each stops the other", async () => {
    const r = await mount();
    fireEvent.click(within(panel()).getByRole("button", { name: "▶ Hear it" }));
    expect(onHear).toHaveBeenCalledTimes(1); // the screen stops a playing intro / outro
    await within(panel()).findByRole("button", { name: "■ Stop" });
    player.stop.mockClear();
    previewing = "intro"; // ▶ Play the intro started
    r.rerender(tree());
    expect(player.stop).toHaveBeenCalled();
    expect(within(panel()).getByRole("button", { name: "▶ Hear it" })).toBeInTheDocument();
  });

  it("with no camera that has sound, Hear it is disabled and says why", async () => {
    CAMS = ALL_CAMS.map((c) => ({ ...c, has_sound: false, lead_max_s: 0, tail_max_s: 0 }));
    await mount();
    const hear = within(panel()).getByRole("button", { name: "▶ Hear it" });
    expect(hear).toBeDisabled();
    expect(hear).toHaveAccessibleDescription("No camera has sound.");
    const room = within(panel()).getByRole("radiogroup", { name: "Room camera" });
    expect(room).toHaveAccessibleDescription("No camera has sound.");
    for (const r of within(room).getAllByRole("radio")) expect(r).toBeDisabled();
  });

  it("Hear it says so when the sound can't be played", async () => {
    player.start.mockRejectedValue(new Error("clip 404"));
    await mount();
    fireEvent.click(within(panel()).getByRole("button", { name: "▶ Hear it" }));
    expect(await within(panel()).findByText("Couldn't play this. Check that the camera's drive is connected, then try again.")).toBeInTheDocument();
    expect(within(panel()).getByRole("button", { name: "▶ Hear it" })).toBeInTheDocument();
  });
});

describe("Export panel: check the fades", () => {
  it("Play the intro and Play the outro hand over to the screen", async () => {
    await mount();
    fireEvent.click(within(panel()).getByRole("button", { name: "▶ Play the intro" }));
    fireEvent.click(within(panel()).getByRole("button", { name: "▶ Play the outro" }));
    expect(onPlay.mock.calls).toEqual([["intro"], ["outro"]]);
  });

  it("Fade lengths unfolds; steps of 0.5 s; a picture or room fade can't be longer than the start or end", async () => {
    await mount({ lead_s: 2, crossfade_s: 9.5 });
    const fold = within(panel()).getByRole("button", { name: /Fade lengths/ });
    expect(fold).toHaveTextContent("picture 1 s · room 1 s · crossfade 9.5 s");
    expect(fold).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(fold);
    fireEvent.click(within(group("Picture fade")).getByRole("button", { name: "Half a second more" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { picture_fade_s: 1.5 }));
    fireEvent.click(await within(group("Picture fade")).findByRole("button", { name: "Half a second more" }));
    await waitFor(() => expect(value("Picture fade")).toBe("2 s"));
    // the start is 2 s before the music: the picture fade stops there
    const more = within(group("Picture fade")).getByRole("button", { name: "Half a second more" });
    expect(more).toBeDisabled();
    expect(more).toHaveAccessibleDescription("No longer than the time before or after the music.");
    fireEvent.click(within(group("Crossfade")).getByRole("button", { name: "Half a second more" }));
    await waitFor(() => expect(value("Crossfade")).toBe("10 s"));
    expect(within(group("Crossfade")).getByRole("button", { name: "Half a second more" })).toBeDisabled();
    fireEvent.click(within(panel()).getByRole("button", { name: "↺ Defaults" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { picture_fade_s: 1, room_fade_s: 1, crossfade_s: 2 }));
    await waitFor(() => expect(within(panel()).queryByRole("button", { name: "↺ Defaults" })).toBeNull());
  });
});

describe("Export panel: export", () => {
  it("Export to Premiere is the panel's one amber button", async () => {
    await mount();
    const amber = panel().querySelectorAll(".btn.primary");
    expect(amber).toHaveLength(1);
    expect(amber[0]).toHaveTextContent("Export to Premiere");
  });

  it("exporting shows where it saved, how to open it in Premiere, Show in Finder, the warnings, and a toast", async () => {
    a.exportPremiere.mockImplementation(async () => {
      exported = { path: FILE, at: "2026-11-18T21:40:00", fingerprint: "f" };
      return { path: FILE, warnings: ["GOPRO 2's files are offline: Premiere will ask you to find them."] };
    });
    await mount();
    fireEvent.click(within(panel()).getByRole("button", { name: "Export to Premiere" }));
    const box = await within(panel()).findByRole("status", { name: "Export result" });
    expect(box).toHaveTextContent("Saved SET 012 full set 2026-11-18 2140.xml");
    expect(box).toHaveTextContent("In Premiere: File › Import, then pick this file.");
    expect(within(panel()).getByText("GOPRO 2's files are offline: Premiere will ask you to find them.")).toBeInTheDocument();
    expect(await screen.findByText("Exported: SET 012 full set 2026-11-18 2140.xml")).toBeInTheDocument();
    fireEvent.click(within(box).getByRole("button", { name: "Show in Finder" }));
    expect(a.revealExport).toHaveBeenCalledWith("p1", FILE);
    expect(within(panel()).getByRole("button", { name: "Export again" })).toHaveClass("primary");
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
    fireEvent.click(within(group("Start")).getByRole("button", { name: "One second more" }));
    const go = within(panel()).getByRole("button", { name: "Export to Premiere" });
    await waitFor(() => expect(go).toBeDisabled());
    fireEvent.click(go);
    expect(a.exportPremiere).not.toHaveBeenCalled();
    await act(async () => answer());
    await waitFor(() => expect(within(panel()).getByRole("button", { name: "Export to Premiere" })).toBeEnabled());
  });

  it("a refused export says what to do, in plain words", async () => {
    a.exportPremiere.mockRejectedValue(new ApiError(409, "edit_stale", "edit is stale"));
    await mount();
    fireEvent.click(within(panel()).getByRole("button", { name: "Export to Premiere" }));
    expect(await within(panel()).findByText("Your cut is out of date. Update it on Cuts, then export.")).toBeInTheDocument();
  });

  it("an export that fails for another reason says so plainly, with the engine's words under Details", async () => {
    a.exportPremiere.mockRejectedValue(new ApiError(500, "write_failed", "No space left on device"));
    await mount();
    fireEvent.click(within(panel()).getByRole("button", { name: "Export to Premiere" }));
    const line = await within(panel()).findByText("Couldn't export. Try again.");
    const box = line.closest(".notice") as HTMLElement;
    expect(within(box).getByText("Details")).toBeInTheDocument();
    expect(box.querySelector("details pre")).toHaveTextContent("write_failed: No space left on device");
  });

  it("an export that can't reach the engine says so, with no Details", async () => {
    a.exportPremiere.mockRejectedValue(new ApiError(0, "network", "Failed to fetch"));
    await mount();
    fireEvent.click(within(panel()).getByRole("button", { name: "Export to Premiere" }));
    const line = await within(panel()).findByText("Can't reach the engine. Try again once it's back.");
    expect(line.closest(".notice")!.querySelector("details")).toBeNull();
  });

  it("a refused change says so plainly, with the engine's words under Details; no_sound is the engine's own sentence", async () => {
    await mount();
    a.patchExport.mockRejectedValueOnce(new ApiError(400, "invalid_body", "lead_s: Input should be less than or equal to 600"));
    fireEvent.click(within(group("Start")).getByRole("button", { name: "One second more" }));
    const line = await within(panel()).findByText("Couldn't save that change. Try again.");
    const box = line.closest(".export-error") as HTMLElement;
    expect(box.querySelector("details pre")).toHaveTextContent("invalid_body: lead_s: Input should be less than or equal to 600");
    a.patchExport.mockRejectedValueOnce(new ApiError(400, "no_sound", "Phone has no sound, so it cannot be the room sound."));
    fireEvent.click(within(group("Start")).getByRole("button", { name: "One second more" }));
    const ns = await within(panel()).findByText("Phone has no sound, so it cannot be the room sound.");
    expect(ns.closest(".export-error")!.querySelector("details")).toBeNull();
  });

  it("before a cut exists: Make your cut first, with a link to Cuts, and nothing to export", async () => {
    blocked = "no_edit";
    await mount();
    expect(await within(panel()).findByRole("heading", { name: "Make your cut first" })).toBeInTheDocument();
    expect(within(panel()).getByRole("link", { name: "Go to Cuts" })).toHaveAttribute("href", "/p/p1/cuts");
    expect(within(panel()).queryByRole("button", { name: "Export to Premiere" })).toBeNull();
    expect(panel().querySelectorAll(".btn.primary")).toHaveLength(0);
  });

  it("after an earlier export that still matches: the result box shows, without this session's warnings", async () => {
    exported = { path: FILE, at: "2026-11-18T21:40:00", fingerprint: "f" };
    await mount();
    await act(async () => {});
    expect(within(panel()).getByRole("status", { name: "Export result" })).toHaveTextContent("Saved SET 012 full set 2026-11-18 2140.xml");
    expect(within(panel()).getByRole("button", { name: "Export again" })).toBeInTheDocument();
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
    return <ExportPanel project={PROJECT} exp={exp} player={player} onRenameSong={onRename} renameOff={renameOff} />;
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
    expect(within(section()).getByRole("heading", { name: "YouTube chapters" })).toHaveClass("side-sub");
    expect(section()).toHaveTextContent("For your YouTube description. Times count from the video's Start.");
    const items = within(list).getAllByRole("listitem");
    expect(items.map((li) => li.querySelector(".mono")!.textContent)).toEqual(["0:00", "4:52", "11:40"]);
    expect(within(list).getByRole("textbox", { name: "Chapter at 0:00 name" })).toHaveValue("Opening");
    const unnamed = within(list).getByRole("textbox", { name: "Chapter at 4:52 name" });
    expect(unnamed).toHaveValue("");
    expect(unnamed).toHaveAttribute("placeholder", "Song 2");
    expect(within(list).getByRole("textbox", { name: "Chapter at 11:40 name" })).toHaveValue("Last One");
    // after Check the fades, before the export button
    const check = panel().querySelector(".export-check")!;
    expect(check.compareDocumentPosition(section()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const go = within(panel()).getByRole("button", { name: "Export to Premiere" });
    expect(section().compareDocumentPosition(go) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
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
    expect(field).toHaveValue("Closer");
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.blur(field);
    expect(onRename).toHaveBeenCalledWith(1, "");
  });

  it("while renames can't run, the names are disabled with the reason", async () => {
    renameOff = "Reconnecting to the engine…";
    const list = await mountChapters();
    const reason = within(section()).getByText("Reconnecting to the engine…");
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
    expect(note).toHaveClass("muted");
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

  it("after export the result names the chapters file", async () => {
    a.exportPremiere.mockImplementation(async () => {
      exported = { path: FILE, at: "2026-11-18T21:40:00", fingerprint: "f" };
      return { path: FILE, warnings: [], chapters_path: FILE.replace(".xml", " YouTube chapters.txt") };
    });
    await mountChapters();
    fireEvent.click(within(panel()).getByRole("button", { name: "Export to Premiere" }));
    const box = await within(panel()).findByRole("status", { name: "Export result" });
    expect(box).toHaveTextContent("and its YouTube chapters beside it");
    expect(within(box).getByText("SET 012 full set 2026-11-18 2140 YouTube chapters.txt")).toHaveClass("mono");
  });

  it("after a reload the result still names the chapters file", async () => {
    exported = { path: FILE, at: "2026-11-18T21:40:00", fingerprint: "f" };
    await mountChapters();
    const box = within(panel()).getByRole("status", { name: "Export result" });
    expect(within(box).getByText("SET 012 full set 2026-11-18 2140 YouTube chapters.txt")).toHaveClass("mono");
  });

  it("Copy is not amber: the panel still has one primary", async () => {
    await mountChapters();
    expect(within(section()).getByRole("button", { name: "Copy" })).not.toHaveClass("primary");
    const amber = panel().querySelectorAll(".btn.primary");
    expect(amber).toHaveLength(1);
    expect(amber[0]).toHaveTextContent("Export to Premiere");
  });
});

describe("Export panel: crowd under the music", () => {
  it("is Off by default; a level is sent as crowd_level and Hear the crowd plays the engine's mix at the first drop", async () => {
    await mount();
    const levels = within(panel()).getByRole("radiogroup", { name: "Crowd under the music" });
    expect(within(levels).getByRole("radio", { name: "Off" })).toHaveAttribute("aria-checked", "true");
    const hear = within(panel()).getByRole("button", { name: "▶ Hear the crowd at Drop 1" });
    expect(hear).toBeDisabled();
    expect(within(panel()).getByText("Only the master during the music.")).toBeInTheDocument();
    fireEvent.click(within(levels).getByRole("radio", { name: "Medium" }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { crowd_level: "medium" }));
    await waitFor(() => expect(within(panel()).getByText("12 dB under the master.")).toBeInTheDocument());
    fireEvent.click(within(panel()).getByRole("button", { name: "▶ Hear the crowd at Drop 1" }));
    await waitFor(() => expect(player.start).toHaveBeenCalledWith({ masterUrl: "/api/projects/p1/export/preview?which=crowd", cameraUrl: null, loop: false }));
    expect(within(panel()).getByRole("button", { name: "■ Stop" })).toBeInTheDocument();
  });
});

describe("Export panel: matched camera colour", () => {
  const matched: ColourView = {
    on: true,
    reference_id: "c2",
    cameras: [
      { camera_id: "c1", status: "matched", line: "Cooler, a little brighter", lumetri: { temperature: -12, tint: 0, exposure: 0.15 } },
      { camera_id: "c2", status: "reference", line: "The reference: unchanged", lumetri: null },
      { camera_id: "c3", status: "log", line: "Not matched: set its LUT in Premiere first", lumetri: null },
    ],
  };

  it("is off by default; switching it on asks the engine and lists each camera in words", async () => {
    a.patchColour.mockImplementation(async () => {
      colour = matched;
      return viewOf(state);
    });
    await mount();
    const sw = within(panel()).getByRole("switch", { name: "Match camera colour" });
    expect(sw).toHaveAttribute("aria-checked", "false");
    expect(within(panel()).queryByRole("list", { name: "Each camera" })).toBeNull();
    fireEvent.click(sw);
    await waitFor(() => expect(a.patchColour).toHaveBeenCalledWith("p1", { on: true }));
    const list = await within(panel()).findByRole("list", { name: "Each camera" });
    expect(within(list).getByText("Cooler, a little brighter")).toBeInTheDocument();
    expect(within(list).getByText("Not matched: set its LUT in Premiere first")).toBeInTheDocument();
    expect(within(within(panel()).getByRole("radiogroup", { name: "Reference camera" })).getByRole("radio", { name: "GOPRO 2" })).toHaveAttribute("aria-checked", "true");
  });

  it("Match to sends the reference; Compare cameras shows each camera at one moment, Before or Matched", async () => {
    colour = matched;
    a.patchColour.mockImplementation(async () => viewOf(state));
    await mount();
    fireEvent.click(within(within(panel()).getByRole("radiogroup", { name: "Reference camera" })).getByRole("radio", { name: "GOPRO 1" }));
    await waitFor(() => expect(a.patchColour).toHaveBeenCalledWith("p1", { reference_id: "c1" }));
    fireEvent.click(within(panel()).getByRole("button", { name: "Compare cameras" }));
    const dlg = screen.getByRole("dialog", { name: "Compare cameras" });
    const img = within(dlg).getByRole("img", { name: "GOPRO 1, matched" });
    expect(img.getAttribute("src")).toBe("/api/projects/p1/export/colour/frame?camera_id=c1&moment=8&matched=true");
    fireEvent.click(within(dlg).getByRole("radio", { name: "Before" }));
    expect(within(dlg).getByRole("img", { name: "GOPRO 1, as filmed" }).getAttribute("src")).toContain("moment=8&matched=false");
    fireEvent.click(within(dlg).getByRole("button", { name: "Later moment ›" }));
    expect(within(dlg).getByRole("img", { name: "GOPRO 1, as filmed" }).getAttribute("src")).toContain("moment=9");
    fireEvent.error(within(dlg).getByRole("img", { name: "Phone, as filmed" }));
    expect(within(dlg).getByText("No picture from this camera here.")).toBeInTheDocument();
    fireEvent.click(within(dlg).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Export panel: the crowd's exact level", () => {
  it("the slider sits on the preset's level, and a custom level reads as Custom with no preset picked", async () => {
    await mount({ crowd_level: "medium" });
    expect(within(panel()).getByRole("slider", { name: "Crowd under the music, exact level" })).toHaveValue("-12");
    cleanup();
    await mount({ crowd_level: "custom", crowd_custom_db: -21 });
    expect(within(panel()).getByRole("slider", { name: "Crowd under the music, exact level" })).toHaveValue("-21");
    expect(within(panel()).getByText("Custom · 21 dB under the master.")).toBeInTheDocument();
    const levels = within(panel()).getByRole("radiogroup", { name: "Crowd under the music" });
    expect(within(levels).queryByRole("radio", { checked: true })).toBeNull();
  });
});

describe("Export panel: where the music starts and ends", () => {
  it("shows the music's span; Change moves an edge to the master's start or the playhead, or back", async () => {
    const set = vi.fn();
    state = { ...DEFAULTS };
    function WithMusic({ edited }: { edited: boolean }) {
      const exp = useExport("p1");
      return (
        <ExportPanel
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
    await screen.findByRole("heading", { name: "Export to Premiere" });
    expect(within(panel()).getByText("1:40 – 31:40")).toBeInTheDocument();
    fireEvent.click(within(panel()).getByRole("button", { name: "Change where the music starts or ends" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Starts at the master's start/ }));
    expect(set).toHaveBeenLastCalledWith("start", 0);
    fireEvent.click(within(panel()).getByRole("button", { name: "Change where the music starts or ends" }));
    expect(screen.getByRole("menuitem", { name: /Starts at the playhead 0:05/ })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Back to what MultiCut found/ })).toBeNull();
    unmount();
    render(
      <MemoryRouter>
        <ToastProvider>
          <WithMusic edited={true} />
        </ToastProvider>
      </MemoryRouter>,
    );
    await screen.findByRole("heading", { name: "Export to Premiere" });
    expect(within(panel()).getByText(/set by you/)).toBeInTheDocument();
    fireEvent.click(within(panel()).getByRole("button", { name: "Change where the music starts or ends" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Back to what MultiCut found/ }));
    expect(set).toHaveBeenLastCalledWith("start", null);
  });
});
