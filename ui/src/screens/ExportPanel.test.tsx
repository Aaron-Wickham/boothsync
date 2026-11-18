/**
 * The Export step's panel (Premiere export, Task 7): Start and end, Room sound with Hear it, Check the fades,
 * Fade lengths, and the one amber Export button with its result. The engine is a small fake: the settings live
 * in `state`, and each answer clamps them the way the engine does (limits from the picture and the room camera).
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExportSettings, ExportView, RoomCamera } from "../api/types";
import { cam, project, rec, sync } from "../test/fixtures";

vi.mock("../lib/engine", () => ({ useEngineEvents: () => {} }));
vi.mock("../api/client", async (orig) => {
  const real = await orig<typeof import("../api/client")>();
  return { ...real, api: { ...real.api, getExport: vi.fn(), patchExport: vi.fn(), exportPremiere: vi.fn(), revealExport: vi.fn() } };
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
const DEFAULTS: ExportSettings = { lead_s: 15, tail_s: 15, room_camera_id: null, picture_fade_s: 1, room_fade_s: 1, crossfade_s: 2 };
const FILE = "/Volumes/T7/012/exports/SET 012 full set 2026-11-18 2140.xml";

let CAMS: RoomCamera[] = ALL_CAMS;
let state: ExportSettings;
let exported: { path: string; at: string; fingerprint: string } | null;
let blocked: ExportView["blocked_reason"];

/** The engine's view of `s`: limits from the picture and the room camera's sound, lead and tail clamped to them. */
function viewOf(s: ExportSettings): ExportView {
  const roomId = CAMS.some((c) => c.has_sound) ? (s.room_camera_id ?? "c1") : null;
  const room = CAMS.find((c) => c.camera_id === roomId) ?? { lead_max_s: PICTURE.lead, tail_max_s: PICTURE.tail };
  const lo = Math.ceil(Math.max(s.picture_fade_s, s.room_fade_s));
  const limits = { lead_min: lo, tail_min: lo, lead_max: Math.max(lo, Math.min(PICTURE.lead, room.lead_max_s)), tail_max: Math.max(lo, Math.min(PICTURE.tail, room.tail_max_s)) };
  const lead = Math.min(Math.max(s.lead_s, limits.lead_min), limits.lead_max);
  const tail = Math.min(Math.max(s.tail_s, limits.tail_min), limits.tail_max);
  if (blocked)
    return { status: "blocked", blocked_reason: blocked, settings: s, effective: null, limits: null, music: null, cameras: [], room_camera_id: null, last_export: null, done: false };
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
  it("the menu says how far each camera's sound reaches; a camera with no sound is disabled with the reason", async () => {
    await mount();
    const room = within(panel()).getByRole("button", { name: "Room sound: GOPRO 1" });
    fireEvent.click(room);
    const menu = screen.getByRole("menu", { name: "Room sound" });
    expect(within(menu).getByRole("menuitem", { name: /GOPRO 1/ })).toHaveTextContent("sound from 20 s before to 12 s after the music");
    expect(within(menu).getByRole("menuitem", { name: /GOPRO 1/ })).toHaveAttribute("aria-current", "true");
    const phone = within(menu).getByRole("menuitem", { name: /Phone/ });
    expect(phone).toBeDisabled();
    expect(phone).toHaveAccessibleDescription("No sound");
    fireEvent.click(within(menu).getByRole("menuitem", { name: /GOPRO 2/ }));
    await waitFor(() => expect(a.patchExport).toHaveBeenLastCalledWith("p1", { room_camera_id: "c2" }));
    expect(await within(panel()).findByRole("button", { name: "Room sound: GOPRO 2" })).toBeInTheDocument();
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
    expect(within(panel()).getByRole("button", { name: "Room sound: none" })).toHaveAccessibleDescription("No camera has sound.");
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
