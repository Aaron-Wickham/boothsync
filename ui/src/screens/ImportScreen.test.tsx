import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import { ENGINE_LOST_COPY } from "../lib/errors";
import type { ColorProfile, ColourSettings, EngineEvent, LocateAnswer, MediaInfo, Project } from "../api/types";
import { cam, job, media, project, rec, sync } from "../test/fixtures";
import { readFileSync } from "node:fs";
import { IMPORT_TOUR } from "./importTour";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    // the cards' own reads: nothing to say here unless a test does
    colourApi: { ...actual.colourApi, get: vi.fn(async () => null) },
    music: { ...actual.music, settings: vi.fn(async () => null), tracks: vi.fn(async () => null) },
    api: {
      // the Sync route renders the real screen
      proxyUrl: actual.api.proxyUrl, masterUrl: actual.api.masterUrl, audioUrl: actual.api.audioUrl, waveform: vi.fn(),
      getProject: vi.fn(), projectJobs: vi.fn(), cancelJob: vi.fn(), retryJob: vi.fn(), health: vi.fn(), pick: vi.fn(),
      setMaster: vi.fn(), addCamera: vi.fn(), patchCamera: vi.fn(), deleteCamera: vi.fn(), importFiles: vi.fn(),
      patchSettings: vi.fn(), setColor: vi.fn(), resync: vi.fn(), listProjects: vi.fn(), createProject: vi.fn(),
      sortFolder: vi.fn(), processRecording: vi.fn(), deleteRecording: vi.fn(), moveRecording: vi.fn(), addSounds: vi.fn(), patchRoom: vi.fn(), deleteRoom: vi.fn(), putBack: vi.fn(), undoImport: vi.fn(), locate: vi.fn(), soundcloudStatus: vi.fn(() => Promise.resolve({ connected: false, key_help: "" })), setTracklist: vi.fn(),
    },
    subscribe: vi.fn(),
  };
});

import { api, colourApi, subscribe } from "../api/client";
import App from "../App";

const a = vi.mocked(api);
const out1 = { ok: true as const, removed: { recs: ["r2"], at: 1 } };
let emit: (e: EngineEvent) => void = () => {};

const m = (over: Partial<MediaInfo>) => ({ ...media("/Users/dj/Movies/Night Crew Assets/#012/GOPRO 2/GX010044.MP4"), ...over });
const gp = () =>
  rec("r2", {
    files: ["/Users/dj/Movies/Night Crew Assets/#012/GOPRO 2/GX010044.MP4", "/x/GX020044.MP4"],
    duration_s: 1491.002,
    media: [
      m({ width: 5312, height: 4648, aspect_label: "8:7", fps: { num: 60000, den: 1001 }, bit_depth: 10, color_profile: "gp_log", color_confidence: 0.72 }),
      m({}),
    ],
  });

const set012 = (over: Partial<Project> = {}) =>
  project({
    cameras: [cam("Cam 1", [rec("r1")], "c1"), cam("Cam 2", [gp()], "c2")],
    sync: { r1: sync("ok", 0.91), r2: sync("needs_review", 0.48) },
    ...over,
  });

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>;
}
function renderScreen() {
  return render(
    <MemoryRouter initialEntries={["/p/p1/import"]}>
      <App />
      <Where />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  // what Import keeps on this Mac: which cameras had a role picked, and cameras added but not yet touched
  localStorage.removeItem("boothsync:roles-chosen:p1");
  localStorage.removeItem("boothsync:new-cameras:p1");
  vi.resetAllMocks();
  vi.mocked(api.waveform).mockResolvedValue({ peaks: [] });
  vi.mocked(subscribe).mockImplementation((cb) => {
    emit = cb;
    return () => {};
  });
  a.getProject.mockResolvedValue(set012());
  a.projectJobs.mockResolvedValue([]);
  // the Import tour opens on a first visit; these tests are about the screen behind it (its own tests clear this)
  localStorage.setItem("boothsync:tour:import", "1");
  localStorage.setItem("boothsync:tour:sync", "1");
});
afterEach(() => {
  document.title = "";
});

const card = (name: string) => screen.getByRole("region", { name });
const strip = () => within(screen.getByRole("region", { name: "Next step" }));
const masterCard = async () => within(await screen.findByRole("region", { name: "Music" }));
// a variable path: Vite rewrites a literal new URL(..., import.meta.url) into a served asset URL
const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
const appCss = read("../styles/app.css");
type Scope = ReturnType<typeof within>;
type User = Pick<typeof userEvent, "click">;
/** opens a camera's Details */
const openDetails = (name: string, user: User = userEvent) => user.click(screen.getByRole("button", { name: `Details for ${name}` }));
/** the value beside a label in the open Details */
const fact = (c: Scope, label: string) => c.getByText(label).closest(".rec-fact")!.querySelector("dd");
/** a camera's ⋯ menu item (Add files…, Paste a path…, Remove camera…) */
const camMenu = async (c: Scope, camName: string, item: string, user: User = userEvent) => {
  await user.click(c.getByRole("button", { name: `Actions for ${camName}` }));
  await user.click(c.getByRole("menuitem", { name: item }));
};
/** the camera's role tiles and "New role", always on its card (nothing to open) */
const rolePalette = async (c: Scope, _user: User = userEvent) => within(c.getByRole("radiogroup", { name: "Camera role" }).parentElement!);
/** the role in force: the lit tile */
const roleTag = (c: Scope) => within(c.getByRole("radiogroup", { name: "Camera role" })).getByRole("radio", { checked: true });
/** the master card's ⋯ menu item (Replace…, Paste a path…, Project format…) */
const masterMenu = async (item: string, user: User = userEvent) => {
  const m = within(screen.getByRole("region", { name: "Music" }));
  await user.click(m.getByRole("button", { name: "Music actions" }));
  await user.click(m.getByRole("menuitem", { name: item }));
};
const onePrimary = () => expect(document.querySelectorAll(".btn.primary")).toHaveLength(1);

describe("Import screen: room sound", () => {
  it("the button adds the picked files; the room sound's row is under the cameras", async () => {
    const h5 = { id: "h5", label: "H5 crowd", channels: [], recordings: [rec("z1", { files: ["/s/z1.wav"], proxy_path: null })] };
    a.pick.mockResolvedValue({ paths: ["/s/z1.wav", "/s/z2.wav"] });
    a.addSounds.mockResolvedValue({ project: set012(), music: false, rooms: ["h5"], unreadable: ["notes.wav"], added: ["z1", "z2"] });
    renderScreen();
    const add = await screen.findByRole("button", { name: "Add room sound" });
    a.getProject.mockResolvedValue(set012({ room_sounds: [h5] } as Partial<Project>));
    await userEvent.click(add);
    expect(a.pick).toHaveBeenCalledWith("sounds");
    expect(a.addSounds).toHaveBeenCalledWith("p1", ["/s/z1.wav", "/s/z2.wav"]);
    const row = await screen.findByRole("region", { name: "H5 crowd" });
    expect(card("Cam 2").compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("Couldn't read notes.wav.")).toBeInTheDocument();
  });
});

describe("Import screen: undo of the project format and a color profile", () => {
  const undo = () => fireEvent.keyDown(document.body, { code: "KeyZ", key: "z", metaKey: true });

  it("⌘Z puts the frame rate back", async () => {
    let now: Partial<Project["settings"]> = {};
    const one = () => set012({ cameras: [cam("Cam 1", [rec("r1")], "c1")], sync: { r1: sync("ok") }, settings: { ...set012().settings, width: 3840, height: 2160, fps: { num: 30000, den: 1001 }, ...now } });
    a.getProject.mockImplementation(async () => one());
    a.patchSettings.mockImplementation(async (_p, patch) => {
      now = { ...now, ...patch };
      return one();
    });
    renderScreen();
    await screen.findByRole("region", { name: "Cam 1" });
    await masterMenu("Project format…");
    const rate = (name: string) => within(screen.getByRole("radiogroup", { name: "Frame rate" })).getByRole("radio", { name });
    await userEvent.click(rate("25"));
    await waitFor(() => expect(rate("25")).toBeChecked());
    undo();
    await waitFor(() => expect(rate("29.97")).toBeChecked());
  });

  it("⌘Z puts a recording's color back to what was found", async () => {
    a.setColor.mockResolvedValue({} as never);
    renderScreen();
    const c = within(await screen.findByRole("region", { name: "Cam 2" }));
    await userEvent.click(await c.findByRole("button", { name: "No, normal color" }));
    await waitFor(() => expect(a.setColor).toHaveBeenLastCalledWith("p1", "r2", "standard"));
    undo();
    await waitFor(() => expect(a.setColor).toHaveBeenLastCalledWith("p1", "r2", null));
  });
});

describe("Import screen: Locate", () => {
  const F = "/Volumes/T7/a/GX010044.MP4";
  const lost = (over = {}) => set012({ cameras: [cam("Cam 1", [rec("r1", { files: [F], offline: true, missing: [F], ...over })], "c1")] });
  const answers = (over: Partial<LocateAnswer>, after = lost()) => a.locate.mockImplementation(async () => {
    a.getProject.mockResolvedValue(after);
    return { project: after, found: [], left: [], ...over };
  });
  const card = async () => within(await screen.findByRole("region", { name: "Cam 1" }));

  it("a row's own button looks for that recording alone; found, its warning goes and focus stays on the card", async () => {
    a.getProject.mockResolvedValue(lost());
    a.pick.mockResolvedValue({ paths: ["/Volumes/T7/b/GX010044.MP4"] });
    answers({ found: [{ rec_id: "r1", was: F, now: "/Volumes/T7/b/GX010044.MP4" }] }, set012({ cameras: [cam("Cam 1", [rec("r1")], "c1")] }));
    renderScreen();
    const c = await card();
    expect(c.getByText("GX010044.MP4 was moved or deleted.")).toBeInTheDocument();
    await userEvent.click(c.getByRole("button", { name: "Locate GX010044.MP4" }));
    expect(await screen.findByText("Found GX010044.MP4")).toBeInTheDocument();
    expect(a.locate).toHaveBeenCalledWith("p1", ["/Volumes/T7/b/GX010044.MP4"], "r1");
    await waitFor(() => expect(c.queryByText(/moved or deleted/)).toBeNull());
    await waitFor(() => expect(screen.getByRole("region", { name: "Cam 1" })).toContainElement(document.activeElement as HTMLElement));
  });

  it("the project is read again before the answer comes: focus still goes to the camera's actions", async () => {
    a.getProject.mockResolvedValue(lost());
    a.pick.mockResolvedValue({ paths: ["/Volumes/T7/b"] });
    let answer!: (v: LocateAnswer) => void;
    a.locate.mockReturnValue(new Promise((r) => (answer = r)));
    renderScreen();
    const c = await card();
    await userEvent.click(c.getByRole("button", { name: "Locate GX010044.MP4" }));
    await c.findByRole("button", { name: "Looking…" });
    const now = set012({ cameras: [cam("Cam 1", [rec("r1")], "c1")] });
    a.getProject.mockResolvedValue(now);
    act(() => emit({ type: "project_changed", project_id: "p1" } as EngineEvent));
    await waitFor(() => expect(c.queryByText(/moved or deleted/)).toBeNull());
    await act(async () => answer({ project: now, found: [{ rec_id: "r1", was: F, now: "/Volumes/T7/b/GX010044.MP4" }], left: [] }));
    await waitFor(() => expect(c.getByRole("button", { name: "Actions for Cam 1" })).toHaveFocus());
  });

  it("the wrong file is refused on the row, with both lengths", async () => {
    a.getProject.mockResolvedValue(lost());
    a.pick.mockResolvedValue({ paths: ["/Volumes/T7/b/GX010044.MP4"] });
    answers({ left: [{ rec_id: "r1", file: "GX010044.MP4", why: "different", length_s: 120, was_s: 600 }] });
    renderScreen();
    const c = await card();
    await userEvent.click(c.getByRole("button", { name: "Locate GX010044.MP4" }));
    expect(await c.findByRole("alert")).toHaveTextContent(/^That's a different recording: .+, not .+\.$/);
    expect(c.getByText("GX010044.MP4 was moved or deleted.")).toBeInTheDocument();
  });

  it("a drive that is away still names its folder, and offers Locate too", async () => {
    a.getProject.mockResolvedValue(lost({ drive_away: true }));
    renderScreen();
    const c = await card();
    expect(c.getByText("Offline. Connect the drive with /Volumes/T7/a.")).toBeInTheDocument();
    expect(c.getByRole("button", { name: "Locate GX010044.MP4" })).toBeEnabled();
  });

  it("the music's card has it too, for the music alone", async () => {
    a.getProject.mockResolvedValue(set012({ master_offline: true }));
    a.pick.mockResolvedValue({ paths: ["/Volumes/T7/b"] });
    a.locate.mockResolvedValue({ project: set012({ master_offline: true }), found: [], left: [{ rec_id: null, file: "x.wav", why: "two_fit" }] });
    renderScreen();
    await screen.findByRole("region", { name: "Cam 1" });
    const name = set012().master_audio!.path.split("/").pop()!;
    await userEvent.click(screen.getByRole("button", { name: `Locate ${name}` }));
    expect(await screen.findByText("Two files there could be x.wav. Choose the file itself.")).toHaveAttribute("role", "alert");
    expect(a.locate).toHaveBeenCalledWith("p1", ["/Volumes/T7/b"], "master");
  });
});

describe("Import screen: undo of how a camera was filmed", () => {
  it("⌘Z puts a camera's own choice back, and ⇧⌘Z makes it again", async () => {
    const view = (choice: ColorProfile | null): ColourSettings => ({
      project_id: "p1",
      cameras: [{ camera_id: "c1", profile: choice ?? "standard", name: choice ? "Another log" : null, approximate: false, choice, auto: "standard", found: null, stale: false, ask: null, own_file: false, note: null }] as unknown as ColourSettings["cameras"],
      profiles: [],
    }) as unknown as ColourSettings;
    vi.mocked(colourApi.get).mockResolvedValue(view(null));
    let stored: ColorProfile | null = null;
    const set = vi.spyOn(colourApi, "setCamera").mockImplementation(async (_p, _c, choice) => view((stored = choice)));
    renderScreen();
    const c = within(await screen.findByRole("region", { name: "Cam 1" }));
    await userEvent.click(c.getByRole("button", { name: /^Details/ }));
    const way = (name: string) => within(c.getByRole("radiogroup", { name: "Cam 1, how it was filmed" })).getByRole("radio", { name });
    await waitFor(() => expect(way("Auto")).toBeChecked());
    await userEvent.click(way("Log"));
    await waitFor(() => expect(way("Log")).toBeChecked());
    expect(stored).toBe("log");
    fireEvent.keyDown(document.body, { code: "KeyZ", key: "z", metaKey: true });
    await waitFor(() => expect(way("Auto")).toBeChecked());
    expect(stored).toBeNull();
    fireEvent.keyDown(document.body, { code: "KeyZ", key: "z", metaKey: true, shiftKey: true });
    await waitFor(() => expect(way("Log")).toBeChecked());
    expect(stored).toBe("log");
    set.mockRestore();
  });
});

describe("Import screen: undo of a room take's tracks", () => {
  type Take = { rec: string; on: string[]; chosen: boolean };
  let takes: Take[];
  const LABELS: Record<string, string> = { Mic: "Room mics", Tr1_2: "Inputs 1–2" };
  /** an engine with one row of two takes, that does what the route does */
  const engine = () => {
    takes = [{ rec: "z1", on: ["Mic"], chosen: false }, { rec: "z2", on: ["Mic", "Tr1_2"], chosen: true }];
    a.getProject.mockImplementation(async () =>
      set012({
        room_sounds: [{ id: "h5", label: "H5", channels: [], recordings: takes.map((t) => rec(t.rec, { tracks_set: t.chosen, tracks: Object.keys(LABELS).map((name) => ({ name, label: LABELS[name], files: [`/s/${t.rec}_${name}.WAV`], media: [], on: t.on.includes(name) })) })) }],
      } as Partial<Project>),
    );
    a.patchRoom.mockImplementation(async (_p, _r, patch) => {
      takes = patch.tracks ?? takes.map((t) => ({ ...t, chosen: true, on: patch.on ? [...new Set([...t.on, patch.track!])] : t.on.filter((n) => n !== patch.track) }));
      return {} as never;
    });
  };
  const inputs = () => screen.getByRole("switch", { name: "Inputs 1–2" });
  const undo = (over = {}) => fireEvent.keyDown(document.body, { code: "KeyZ", key: "z", metaKey: true, ...over });

  it("⌘Z puts every take back exactly as it was, ⇧⌘Z turns the track on again", async () => {
    engine();
    const start = structuredClone(takes);
    renderScreen();
    await userEvent.click(await screen.findByRole("switch", { name: "Inputs 1–2" }));
    await waitFor(() => expect(inputs()).toBeChecked());
    const after = structuredClone(takes);
    undo();
    await waitFor(() => expect(inputs()).not.toBeChecked());
    expect(takes).toEqual(start);
    expect(await screen.findByText("Undid: Inputs 1–2 on.")).toBeInTheDocument();
    undo({ shiftKey: true });
    await waitFor(() => expect(inputs()).toBeChecked());
    expect(takes).toEqual(after);
  });

  it("a refused press is no step, and a refused undo says so and can be tried again", async () => {
    engine();
    renderScreen();
    await screen.findByRole("switch", { name: "Inputs 1–2" });
    a.patchRoom.mockRejectedValueOnce(new Error("no"));
    await userEvent.click(inputs());
    await screen.findByText(/Couldn't change it/);
    undo();
    expect(a.patchRoom).toHaveBeenCalledTimes(1);
    await userEvent.click(inputs());
    await waitFor(() => expect(inputs()).toBeChecked());
    a.patchRoom.mockRejectedValueOnce(new Error("no"));
    undo();
    expect(await screen.findByText("Couldn't undo “Inputs 1–2 on”. Try again.")).toBeInTheDocument();
    undo();
    await waitFor(() => expect(inputs()).not.toBeChecked());
  });
});

describe("Import screen: undo of the cards' own settings", () => {
  const undo = (over = {}) => fireEvent.keyDown(document.body, { code: "KeyZ", key: "z", metaKey: true, ...over });
  /** an engine that keeps what it is told */
  const engine = (over: Partial<Project> = {}) => {
    let p = set012(over);
    a.getProject.mockImplementation(async () => structuredClone(p));
    a.patchCamera.mockImplementation(async (_p, id, patch) => {
      p = { ...p, cameras: p.cameras.map((c) => (c.id === id ? ({ ...c, ...patch } as typeof c) : c)) };
      return {} as never;
    });
    a.patchRoom.mockImplementation(async (_p, id, patch) => {
      p = {
        ...p,
        room_sounds: p.room_sounds!.map((r) => (r.id !== id ? r : { ...r, label: patch.label ?? r.label, recordings: r.recordings.map((x) => ({ ...x, audio_pair: patch.audio_pair ?? x.audio_pair })) })),
      };
      return {} as never;
    });
    a.moveRecording.mockImplementation(async (_p, id, to) => {
      const cams = structuredClone(p.cameras);
      const from = cams.find((c) => c.recordings.some((r) => r.id === id))!;
      const moved = from.recordings.splice(from.recordings.findIndex((r) => r.id === id), 1)[0];
      let dst = cams.find((c) => c.id === (to.camera_id ?? to.camera?.id));
      if (!dst) {
        dst = to.camera ? { ...to.camera, recordings: [] } : cam("Cam 3", [], "made");
        cams.splice(to.camera_at ?? cams.indexOf(from) + 1, 0, dst);
      }
      dst.recordings.splice(to.at ?? dst.recordings.length, 0, moved);
      p = { ...p, cameras: cams.filter((c) => c.recordings.length) };
      return structuredClone(dst);
    });
    return () => p;
  };
  const steps = () => within(screen.getByRole("navigation", { name: "Project steps" }));
  const rename = async (from: string, to: string) => {
    await userEvent.click(await screen.findByRole("button", { name: `Rename ${from}` }));
    await userEvent.keyboard(`${to}{Enter}`);
    await screen.findByRole("region", { name: to });
  };

  it("a camera's name, role and how it's held come back one by one, also after a look at Sync", async () => {
    const start: Project["cameras"][number] = { ...cam("Cam 1", [rec("r1")], "c1"), role: "other" };
    const now = engine({ cameras: [start, cam("Cam 2", [gp()], "c2")] });
    renderScreen();
    await rename("Cam 1", "Booth cam");
    await waitFor(() => expect(now().cameras[0].label).toBe("Booth cam"));
    const c = within(card("Booth cam"));
    expect(c.queryByRole("radio", { name: "Decks", checked: true })).toBeNull();
    await userEvent.click(c.getByRole("radio", { name: "Decks" }));
    await userEvent.click(c.getByRole("radio", { name: "Handheld" }));
    await waitFor(() => expect(now().cameras[0].motion).toBe("mobile"));
    await userEvent.click(steps().getByRole("link", { name: /Sync/ }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/sync"));
    await userEvent.click(steps().getByRole("link", { name: /Import/ }));
    await screen.findByRole("region", { name: "Booth cam" });
    undo();
    await waitFor(() => expect(now().cameras[0].motion).toBe(start.motion));
    undo();
    // back to nothing picked, not to "Other" picked
    expect(await within(card("Booth cam")).findByText("Choose what this camera shows")).toBeInTheDocument();
    expect(now().cameras[0].role).toBe(start.role);
    undo();
    expect(await screen.findByRole("region", { name: "Cam 1" })).toBeInTheDocument();
    undo({ shiftKey: true });
    expect(await screen.findByRole("region", { name: "Booth cam" })).toBeInTheDocument();
  });

  it("a room sound's name and its mics come back", async () => {
    const h5 = { id: "h5", label: "H5", channels: [{ first: 0, count: 2, label: "Mics 1–2" }, { first: 2, count: 2, label: "Mics 3–4" }], recordings: [rec("z1", { audio_pair: 0 })] };
    const now = engine({ room_sounds: [h5] } as Partial<Project>);
    renderScreen();
    await rename("H5", "Balcony");
    await userEvent.click(screen.getByRole("radio", { name: "Mics 3–4" }));
    await waitFor(() => expect(now().room_sounds![0].recordings[0].audio_pair).toBe(2));
    undo();
    await waitFor(() => expect(screen.getByRole("radio", { name: "Mics 1–2" })).toBeChecked());
    undo();
    expect(await screen.findByRole("region", { name: "H5" })).toBeInTheDocument();
  });

  it("two cameras' files in one: the overlap shows with Details closed, one press splits them, and undo joins them again", async () => {
    const over = { code: "overlaps_recording", short: "Overlaps another clip", detail: "GX010035 overlaps GX010033 by 700.0 s.", level: "warn", ref_recording_id: "r1" };
    const two = [rec("r1", { files: ["/v/GX010033.MP4"] }), rec("r3", { files: ["/v/GX010035.MP4"] })];
    const now = engine({ cameras: [cam("Cam 1", two, "c1"), cam("Cam 2", [gp()], "c2")], sync: { r1: sync("ok", 0.9), r3: { ...sync("needs_review", 0.8), reasons: [over] } } } as Partial<Project>);
    renderScreen();
    const c = within(await screen.findByRole("region", { name: "Cam 1" }));
    expect(c.getByText("GX010035 was filmed at the same time as GX010033")).toBeInTheDocument();
    await userEvent.click(c.getByRole("button", { name: "Make it its own camera" }));
    expect(await screen.findByRole("region", { name: "Cam 3" })).toBeInTheDocument();
    expect(now().cameras.map((x) => x.recordings.map((r) => r.id))).toEqual([["r1"], ["r3"], ["r2"]]);
    undo();
    await waitFor(() => expect(screen.queryByRole("region", { name: "Cam 3" })).toBeNull());
    expect(now().cameras.map((x) => x.recordings.map((r) => r.id))).toEqual([["r1", "r3"], ["r2"]]);
    undo({ shiftKey: true });
    expect(await screen.findByRole("region", { name: "Cam 3" })).toBeInTheDocument();
  });

  it("Details moves a file to another camera; a camera left empty goes, and undo brings it back in its place", async () => {
    const now = engine();
    const start = now().cameras;
    renderScreen();
    await screen.findByRole("region", { name: "Cam 1" });
    await openDetails("Cam 1");
    const move = within(within(card("Cam 1")).getByRole("group", { name: /^Move .* to$/ }));
    expect(move.queryByRole("button", { name: "New camera" })).toBeNull(); // its only file: it has its own camera already
    await userEvent.click(move.getByRole("button", { name: "Cam 2" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Cam 1" })).toBeNull());
    expect(now().cameras).toHaveLength(1);
    undo();
    expect(await screen.findByRole("region", { name: "Cam 1" })).toBeInTheDocument();
    expect(now().cameras).toEqual(start);
  });
});

describe("Import screen: undo of adding and removing", () => {
  const undo = (over = {}) => fireEvent.keyDown(document.body, { code: "KeyZ", key: "z", metaKey: true, ...over });
  type Out = { row: Project["cameras"][number]; at: number; recs: string[]; whole: boolean };
  /** an engine that takes rows and recordings out and puts them back, as the real one does */
  const engine = (over: Partial<Project> = {}) => {
    let p = set012(over);
    a.getProject.mockImplementation(async () => structuredClone(p));
    a.addCamera.mockImplementation(async (_p, label) => {
      const made = { ...cam(label ?? `Cam ${p.cameras.length + 1}`, [], `n${p.cameras.length}`), role: "other" };
      p = { ...p, cameras: [...p.cameras, made] };
      return structuredClone(made);
    });
    a.patchCamera.mockImplementation(async (_p, id, patch) => {
      p = { ...p, cameras: p.cameras.map((c) => (c.id === id ? ({ ...c, ...patch } as typeof c) : c)) };
      return {} as never;
    });
    const out = (key: "cameras" | "room_sounds", id: string, recId?: string) => {
      const rows = structuredClone((p[key] ?? []) as Project["cameras"]);
      const at = rows.findIndex((c) => c.id === id);
      if (at < 0) throw new ApiError(404, "not_found", "");
      const row = structuredClone(rows[at]);
      const recs = row.recordings.map((r) => r.id).filter((r) => !recId || r === recId);
      const whole = !recId || (key === "room_sounds" && recs.length === row.recordings.length);
      if (whole) rows.splice(at, 1);
      else rows[at].recordings = rows[at].recordings.filter((r) => r.id !== recId);
      p = { ...p, [key]: rows };
      return { ok: true as const, removed: { key, row, at, recs, whole } as never };
    };
    a.deleteCamera.mockImplementation(async (_p, id) => out("cameras", id));
    a.deleteRoom.mockImplementation(async (_p, id) => out("room_sounds", id));
    a.deleteRecording.mockImplementation(async (_p, id) => {
      const inCam = p.cameras.find((c) => c.recordings.some((r) => r.id === id));
      const inRoom = p.room_sounds?.find((c) => c.recordings.some((r) => r.id === id));
      return inCam ? out("cameras", inCam.id, id) : out("room_sounds", inRoom!.id, id);
    });
    a.putBack.mockImplementation(async (_p, removed) => {
      for (const o of [...(removed as unknown as (Out & { key: "cameras" | "room_sounds" })[])].reverse()) {
        const rows = structuredClone((p[o.key] ?? []) as Project["cameras"]);
        let row = rows.find((c) => c.id === o.row.id);
        if (!row) rows.splice(o.at, 0, (row = { ...structuredClone(o.row), recordings: [] }));
        o.row.recordings.forEach((r, i) => o.recs.includes(r.id) && row!.recordings.splice(i, 0, r));
        p = { ...p, [o.key]: rows };
      }
      return { ok: true, recordings: [] };
    });
    a.importFiles.mockImplementation(async (_p, id) => {
      p = { ...p, cameras: p.cameras.map((c) => (c.id === id ? { ...c, recordings: [...c.recordings, rec("new1")] } : c)) };
      return { id: "j1", kind: "import", project_id: "p1", target: id, status: "done", progress: 1, message: "", error: null } as never;
    });
    a.undoImport.mockImplementation(async () => {
      const c = p.cameras.find((x) => x.recordings.some((r) => r.id === "new1"))!;
      return { ok: true, removed: [out("cameras", c.id, "new1").removed] };
    });
    a.addSounds.mockImplementation(async () => {
      p = { ...p, room_sounds: [...(p.room_sounds ?? []), { id: "h9", label: "ZOOM9", channels: [], recordings: [rec("z9")] }] as never };
      return { project: p, music: false, rooms: ["h9"], unreadable: [], added: ["z9"] };
    });
    return () => p;
  };
  const menu = async (name: string, item: string) => {
    await userEvent.click(await screen.findByRole("button", { name: `Actions for ${name}` }));
    await userEvent.click(screen.getByRole("menuitem", { name: item }));
  };

  it("a removed camera goes at once, and the toast's Undo brings it back in its place", async () => {
    const now = engine();
    const start = now().cameras;
    renderScreen();
    await menu("Cam 1", "Remove camera");
    await waitFor(() => expect(screen.queryByRole("region", { name: "Cam 1" })).toBeNull());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Actions for Cam 2" })).toHaveFocus();
    const toast = (await screen.findByText("Removed Cam 1")).closest<HTMLElement>(".toast")!;
    await userEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    expect(await screen.findByRole("region", { name: "Cam 1" })).toBeInTheDocument();
    expect(now().cameras).toEqual(start);
    undo({ shiftKey: true });
    await waitFor(() => expect(now().cameras).toHaveLength(1));
    undo();
    await waitFor(() => expect(now().cameras).toEqual(start));
  });

  it("the toast goes once something else changes, so its Undo never takes back another change", async () => {
    engine();
    renderScreen();
    await menu("Cam 1", "Remove camera");
    await screen.findByText("Removed Cam 1");
    await userEvent.click(within(card("Cam 2")).getByRole("radio", { name: "Handheld" }));
    await waitFor(() => expect(screen.queryByText("Removed Cam 1")).toBeNull());
  });

  it("a removed recording comes back between its neighbors", async () => {
    const now = engine({ cameras: [cam("Cam 1", [rec("r1"), rec("r3"), rec("r4")], "c1")], sync: {} });
    const start = now().cameras;
    renderScreen();
    await screen.findByRole("region", { name: "Cam 1" });
    await openDetails("Cam 1");
    await userEvent.click(screen.getAllByRole("button", { name: /^Remove r3$/ })[0]);
    await waitFor(() => expect(now().cameras[0].recordings.map((r) => r.id)).toEqual(["r1", "r4"]));
    undo();
    await waitFor(() => expect(now().cameras).toEqual(start));
  });

  it("a removed room sound comes back", async () => {
    const now = engine({ room_sounds: [{ id: "h5", label: "H5", channels: [], recordings: [rec("z1")] }] } as Partial<Project>);
    const start = now().room_sounds;
    renderScreen();
    await menu("H5", "Remove room sound");
    await waitFor(() => expect(now().room_sounds).toEqual([]));
    expect(await screen.findByText("Removed H5")).toBeInTheDocument();
    undo();
    await waitFor(() => expect(now().room_sounds).toEqual(start));
  });

  it("an added camera and the files put in it are taken back one by one, and come again", async () => {
    const now = engine();
    a.pick.mockResolvedValue({ paths: ["/Volumes/T7/GOPRO 7/GX010001.MP4"] });
    renderScreen();
    await screen.findByRole("region", { name: "Cam 1" });
    await userEvent.click(screen.getAllByRole("button", { name: "Add camera" })[0]);
    await userEvent.keyboard("{Escape}"); // the name it opens on
    await menu("Cam 3", "Add files…");
    expect(await screen.findByRole("region", { name: "GOPRO 7" })).toBeInTheDocument();
    await waitFor(() => expect(now().cameras[2]).toMatchObject({ label: "GOPRO 7", recordings: [{ id: "new1" }] }));
    undo();
    // the name its footage gave it goes too
    await waitFor(() => expect(now().cameras[2]).toMatchObject({ label: "Cam 3", recordings: [] }));
    expect(a.undoImport).toHaveBeenCalledWith("p1", "j1");
    undo();
    await waitFor(() => expect(now().cameras).toHaveLength(2));
    undo({ shiftKey: true });
    await waitFor(() => expect(now().cameras).toHaveLength(3));
    undo({ shiftKey: true });
    await waitFor(() => expect(now().cameras[2]).toMatchObject({ label: "GOPRO 7", recordings: [{ id: "new1" }] }));
    expect(a.importFiles).toHaveBeenCalledTimes(1);
  });

  it("an import taken back before it added anything is started again by a redo", async () => {
    engine();
    a.pick.mockResolvedValue({ paths: ["/v/GX010001.MP4"] });
    a.importFiles.mockResolvedValue({ id: "j1", kind: "import", project_id: "p1", target: "c1", status: "done", progress: 1, message: "", error: null } as never);
    a.undoImport.mockResolvedValue({ ok: true, removed: [] });
    renderScreen();
    await menu("Cam 1", "Add files…");
    await waitFor(() => expect(a.importFiles).toHaveBeenCalledTimes(1));
    undo();
    await waitFor(() => expect(a.undoImport).toHaveBeenCalled());
    undo({ shiftKey: true });
    await waitFor(() => expect(a.importFiles).toHaveBeenCalledTimes(2));
  });

  it("an added room sound is taken back and comes again", async () => {
    const now = engine();
    a.pick.mockResolvedValue({ paths: ["/s/ZOOM9.WAV"] });
    renderScreen();
    await userEvent.click(await screen.findByRole("button", { name: "Add room sound" }));
    await screen.findByRole("region", { name: "ZOOM9" });
    undo();
    await waitFor(() => expect(now().room_sounds).toEqual([]));
    undo({ shiftKey: true });
    await waitFor(() => expect(now().room_sounds).toHaveLength(1));
  });
});

describe("Import screen", () => {
  it("a recording's clipped or silent camera sound is one short line, the engine's words in its title", async () => {
    a.getProject.mockResolvedValue(
      set012({ cameras: [cam("Cam 1", [rec("r1", { warnings: ["Its sound clips in 2.3% of it: too loud for its mic. Pick another camera for the room sound."] })], "c1")], sync: {} }),
    );
    renderScreen();
    const c = within(await screen.findByRole("region", { name: "Cam 1" }));
    expect(c.queryByText("Sound clips in 2.3%")).toBeNull(); // nothing to act on: it waits in Details
    await openDetails("Cam 1");
    const list = c.getByRole("list", { name: "Warnings for r1" });
    const line = within(list).getByText("Sound clips in 2.3%");
    expect(line.parentElement).toHaveAttribute("title", "Its sound clips in 2.3% of it: too loud for its mic. Pick another camera for the room sound.");
    expect(within(list).getByText(/too loud for its mic/)).toHaveClass("sr-only");
  });

  it("a camera's row says its size, length and state; Details has the rest, and its warnings", async () => {
    renderScreen();
    const c = within(await screen.findByRole("region", { name: "Cam 2" }));
    expect(c.getByText("5.3K, 24:51")).toBeInTheDocument();
    expect(c.getByText("Needs a look").closest(".cam-status")).toHaveClass("tone-review");
    // only the question that needs an answer shows without opening anything
    const list = () => within(c.getByRole("list", { name: "Warnings for GX010044" }));
    expect(list().getByText("Looks flat and gray, like log footage. Is it?")).toBeInTheDocument();
    expect(list().queryByText("Cropped to 16:9 in the full set.")).toBeNull();
    expect(c.queryByText("Frame rate")).toBeNull();
    await openDetails("Cam 2");
    expect(screen.getByRole("button", { name: "Details for Cam 2" })).toHaveAttribute("aria-expanded", "true");
    expect(fact(c, "Files, 2 chapters")).toHaveTextContent("GX010044.MP4GX020044.MP4");
    expect(fact(c, "Picture")).toHaveTextContent("5312×4648, 10-bit");
    expect(fact(c, "Frame rate")).toHaveTextContent("59.94 a second");
    expect(fact(c, "Color")).toHaveTextContent("Probably log");
    expect(fact(c, "Sync")).toHaveTextContent("48% sure");
    expect(list().getByText("Filmed at 59.94 frames a second. It will be matched to the project's 29.97.")).toBeInTheDocument();
    expect(list().getByText("Cropped to 16:9 in the full set.")).toBeInTheDocument();
  });

  it("shows the first warn reason next to the sync badge, nothing for a clean recording", async () => {
    const reasons = [
      { code: "placed_by_clock", short: "Placed by camera clock", detail: "d0", level: "info" },
      { code: "low_agreement", short: "Weak match", detail: "Only 3 of 9 windows agree.", level: "warn" },
      { code: "few_check_points", short: "Few check points", detail: "d2", level: "warn" },
    ] as const;
    a.getProject.mockResolvedValue(set012({ sync: { r1: sync("ok", 0.91), r2: { ...sync("needs_review", 0.48), reasons: [...reasons] } } }));
    renderScreen();
    const c2 = within(await screen.findByRole("region", { name: "Cam 2" }));
    await openDetails("Cam 2");
    await openDetails("Cam 1");
    expect(c2.getByText("Weak match")).toHaveAttribute("title", "Only 3 of 9 windows agree.");
    expect(c2.queryByText("Few check points")).toBeNull();
    expect(c2.queryByText("Placed by camera clock")).toBeNull();
    expect(within(card("Cam 1")).queryByText("Weak match")).toBeNull();
  });

  it("keeps a fine camera folded; its details note a clock-placed recording quietly", async () => {
    const quiet = { ...sync("ok", 0.9), reasons: [{ code: "placed_by_clock", short: "Placed by camera clock", detail: "d", level: "info" }, { code: "low_agreement", short: "Old doubt", detail: "d", level: "warn" }] } as const;
    a.getProject.mockResolvedValue(set012({ sync: { r1: { ...quiet, reasons: [...quiet.reasons] }, r2: sync("ok", 0.9) } }));
    renderScreen();
    const c1 = within(await screen.findByRole("region", { name: "Cam 1" }));
    expect(c1.getByText("Ready")).toBeInTheDocument();
    expect(c1.queryByText("r1.MP4")).toBeNull();
    await openDetails("Cam 1");
    expect(c1.queryByText("Old doubt")).toBeNull();
    expect(c1.getByRole("img", { name: "Note: placed using camera clock" })).toBeInTheDocument();
  });

  it("tells same-named recordings in one camera apart by folder", async () => {
    a.getProject.mockResolvedValue(
      set012({
        cameras: [cam("Cam 1", [rec("a", { files: ["/x/Card A/GX010001.MP4"] }), rec("b", { files: ["/x/Card B/GX010001.MP4"] })], "c1")],
        sync: {},
      }),
    );
    renderScreen();
    const c = within(await screen.findByRole("region", { name: "Cam 1" }));
    await openDetails("Cam 1");
    expect(c.getByText(/Card A/)).toBeInTheDocument();
    expect(c.getByText(/Card B/)).toBeInTheDocument();
  });

  it("changing the role patches the camera", async () => {
    a.patchCamera.mockImplementation(async () => {
      a.getProject.mockResolvedValue(set012({ cameras: [{ ...cam("Cam 1", [rec("r1")], "c1"), role: "crowd" }, cam("Cam 2", [gp()], "c2")] }));
      return cam("Cam 1", [], "c1");
    });
    renderScreen();
    const c = within(await screen.findByRole("region", { name: "Cam 1" }));
    expect(roleTag(c)).toHaveAccessibleName("Wide");
    await userEvent.click((await rolePalette(c)).getByRole("radio", { name: "Crowd" }));
    expect(a.patchCamera).toHaveBeenCalledWith("p1", "c1", { role: "crowd" });
    expect(c.queryByRole("dialog", { name: "Camera role" })).toBeNull();
    expect(roleTag(c)).toHaveAccessibleName("Crowd");
  });

  it("a portrait camera has a Use in the full set switch, off until turned on; a landscape one has none", async () => {
    const phone = rec("r3", { media: [{ ...media("/x/IMG_0001.MOV"), width: 1080, height: 1920, aspect_label: "9:16" }] });
    a.getProject.mockResolvedValue(set012({ cameras: [cam("Cam 1", [rec("r1")], "c1"), cam("Phone", [phone], "c3")] }));
    a.patchCamera.mockResolvedValue(cam("Phone", [phone], "c3"));
    renderScreen();
    const c = within(await screen.findByRole("region", { name: "Phone" }));
    const sw = c.getByRole("switch", { name: "Use in the full set" });
    expect(sw).toHaveAttribute("aria-checked", "false");
    expect(c.getByText("Its shape doesn't fit the set. Clips still use it.")).toBeInTheDocument();
    await userEvent.click(sw);
    expect(a.patchCamera).toHaveBeenCalledWith("p1", "c3", { full_set: true });
    expect(within(screen.getByRole("region", { name: "Cam 1" })).queryByRole("switch", { name: "Use in the full set" })).toBeNull();
  });

  it("how the cameras were filmed: a failed read says so, with Try again", async () => {
    vi.mocked(colourApi.get).mockRejectedValueOnce(new ApiError(500, "boom", ""));
    renderScreen();
    const said = await screen.findByText("Couldn't load how the cameras were filmed.");
    await userEvent.click(within(said.closest("[role=alert]") as HTMLElement).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByText("Couldn't load how the cameras were filmed.")).toBeNull());
  });

  it("reverts the role and says why when saving fails", async () => {
    a.patchCamera.mockRejectedValue(new ApiError(500, "boom", "The disk is full."));
    renderScreen();
    const c = within(await screen.findByRole("region", { name: "Cam 1" }));
    await userEvent.click((await rolePalette(c)).getByRole("radio", { name: "Crowd" }));
    expect(await c.findByText("Couldn't save the role. The disk is full.")).toBeInTheDocument();
    expect(roleTag(c)).toHaveAccessibleName("Wide");
  });

  it("renames a camera on Enter, reverts on Esc and on empty", async () => {
    a.patchCamera.mockImplementation(async () => {
      a.getProject.mockResolvedValue(set012({ cameras: [cam("Stage left", [rec("r1")], "c1"), cam("Cam 2", [gp()], "c2")] }));
      return cam("Stage left", [], "c1");
    });
    renderScreen();
    const user = userEvent.setup();
    await screen.findByRole("region", { name: "Cam 1" });
    await user.click(screen.getByRole("button", { name: "Rename Cam 1" }));
    const input = screen.getByLabelText("Camera name");
    expect(input).toHaveAttribute("maxlength", "120"); // as a project's
    await user.clear(input);
    await user.type(input, "Stage left{Enter}");
    expect(a.patchCamera).toHaveBeenCalledWith("p1", "c1", { label: "Stage left" });
    await user.click(screen.getByRole("button", { name: "Rename Stage left" }));
    await user.type(screen.getByLabelText("Camera name"), "zzz{Escape}");
    expect(screen.queryByLabelText("Camera name")).not.toBeInTheDocument();
    expect(a.patchCamera).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Rename Stage left" }));
    await user.clear(screen.getByLabelText("Camera name"));
    await user.tab();
    expect(a.patchCamera).toHaveBeenCalledTimes(1);
  });

  it("the camera name is not a click target; the pencil button is the one way in, and Enter works on it", async () => {
    renderScreen();
    const user = userEvent.setup();
    await screen.findByRole("region", { name: "Cam 1" });
    const label = within(card("Cam 1")).getByRole("heading", { name: "Cam 1" });
    expect(label).not.toHaveAttribute("tabindex");
    await user.click(label);
    expect(screen.queryByLabelText("Camera name")).not.toBeInTheDocument();
    within(card("Cam 1")).getByRole("button", { name: "Rename Cam 1" }).focus();
    await user.keyboard("{Enter}");
    expect(screen.getByLabelText("Camera name")).toHaveFocus();
  });

  describe("role and motion", () => {
    it("the role tiles show the presets, this project's custom roles, then + New role; the current one is lit", async () => {
      a.getProject.mockResolvedValue(set012({ cameras: [{ ...cam("Cam 1", [rec("r1")], "c1"), role: "Balcony" }, cam("Cam 2", [gp()], "c2")] }));
      renderScreen();
      const c = within(await screen.findByRole("region", { name: "Cam 1" }));
      expect(roleTag(c)).toHaveAccessibleName("Balcony");
      const p = await rolePalette(c);
      // tiles on the card itself, each with an icon; nothing to open first
      expect(c.queryByRole("dialog", { name: "Camera role" })).toBeNull();
      expect(p.getAllByRole("radio").map((o) => o.textContent)).toEqual(["Wide", "Decks", "DJ face", "Crowd", "Booth side", "Behind the DJ", "Other", "Balcony"]);
      for (const tile of p.getAllByRole("radio")) expect(tile.querySelector("svg")).not.toBeNull();
      expect(p.getByRole("button", { name: "New role" })).toBeInTheDocument();
      expect(p.getByRole("radio", { name: "Balcony" })).toBeChecked();
      expect(p.getByRole("radio", { name: "Wide" })).not.toBeChecked();
    });

    it("+ New role opens a 40-character input; Enter saves the trimmed name", async () => {
      a.patchCamera.mockResolvedValue(cam("Cam 1", [], "c1"));
      renderScreen();
      const user = userEvent.setup();
      const c = within(await screen.findByRole("region", { name: "Cam 1" }));
      await user.click((await rolePalette(c, user)).getByRole("button", { name: "New role" }));
      const input = c.getByLabelText("Role name");
      expect(input).toHaveFocus();
      expect(input).toHaveAttribute("maxlength", "40");
      await user.type(input, "  Balcony {Enter}");
      expect(a.patchCamera).toHaveBeenCalledWith("p1", "c1", { role: "Balcony" });
      expect(c.queryByLabelText("Role name")).not.toBeInTheDocument();
    });

    it("Esc, a blank Enter and a blank blur cancel back to the previous role", async () => {
      renderScreen();
      const user = userEvent.setup();
      const c = within(await screen.findByRole("region", { name: "Cam 1" }));
      const newRole = async () => user.click((await rolePalette(c, user)).getByRole("button", { name: "New role" }));
      await newRole();
      await user.type(c.getByLabelText("Role name"), "Bal{Escape}");
      expect(roleTag(c)).toHaveAccessibleName("Wide");
      expect(roleTag(c)).toHaveFocus();
      await newRole();
      await user.type(c.getByLabelText("Role name"), "   {Enter}");
      expect(roleTag(c)).toHaveAccessibleName("Wide");
      await newRole();
      await user.tab();
      expect(roleTag(c)).toHaveAccessibleName("Wide");
      expect(a.patchCamera).not.toHaveBeenCalled();
    });

    it("a blur after Esc (as a browser may fire on removal) does not save the typed text", async () => {
      renderScreen();
      const user = userEvent.setup();
      const c = within(await screen.findByRole("region", { name: "Cam 1" }));
      await user.click((await rolePalette(c, user)).getByRole("button", { name: "New role" }));
      const input = c.getByLabelText("Role name");
      await user.type(input, "Bal");
      // simulate a browser that blurs the input as it is removed
      input.addEventListener("keydown", (e) => {
        if ((e as KeyboardEvent).key === "Escape") queueMicrotask(() => fireEvent.blur(input));
      });
      await user.keyboard("{Escape}");
      fireEvent.blur(input);
      expect(a.patchCamera).not.toHaveBeenCalled();
      expect(roleTag(c)).toHaveFocus();
    });

    it("Tab out of the role input saves once and leaves focus on the next control", async () => {
      a.patchCamera.mockResolvedValue(cam("Cam 1", [], "c1"));
      renderScreen();
      const user = userEvent.setup();
      const c = within(await screen.findByRole("region", { name: "Cam 1" }));
      await user.click((await rolePalette(c, user)).getByRole("button", { name: "New role" }));
      await user.type(c.getByLabelText("Role name"), "Balcony");
      await user.tab();
      expect(a.patchCamera).toHaveBeenCalledTimes(1);
      expect(a.patchCamera).toHaveBeenCalledWith("p1", "c1", { role: "Balcony" });
      expect(c.getByRole("radio", { name: "Fixed" })).toHaveFocus();
    });

    it("Enter saves once even if a blur follows", async () => {
      a.patchCamera.mockResolvedValue(cam("Cam 1", [], "c1"));
      renderScreen();
      const user = userEvent.setup();
      const c = within(await screen.findByRole("region", { name: "Cam 1" }));
      await user.click((await rolePalette(c, user)).getByRole("button", { name: "New role" }));
      const input = c.getByLabelText("Role name");
      await user.type(input, "Balcony{Enter}");
      fireEvent.blur(input);
      expect(a.patchCamera).toHaveBeenCalledTimes(1);
    });

    it("a failed custom-role save says so and reverts", async () => {
      a.patchCamera.mockRejectedValue(new ApiError(422, "bad", "That name is too long."));
      renderScreen();
      const user = userEvent.setup();
      const c = within(await screen.findByRole("region", { name: "Cam 1" }));
      await user.click((await rolePalette(c, user)).getByRole("button", { name: "New role" }));
      await user.type(c.getByLabelText("Role name"), "Balcony{Enter}");
      expect(await c.findByText("Couldn't save the role. That name is too long.")).toBeInTheDocument();
      expect(roleTag(c)).toHaveAccessibleName("Wide");
    });

    it("how it's held is Fixed, Handheld or Gimbal side by side on the row, each explained on hover, and saves at once", async () => {
      a.patchCamera.mockResolvedValue(cam("Cam 1", [], "c1"));
      renderScreen();
      const user = userEvent.setup();
      const c = within(await screen.findByRole("region", { name: "Cam 1" }));
      const motion = within(c.getByRole("radiogroup", { name: "How it's held" }));
      expect(motion.getAllByRole("radio").map((o) => o.textContent)).toEqual(["Fixed", "Handheld", "Gimbal"]);
      expect(motion.getByRole("radio", { name: "Fixed" })).toHaveAttribute("aria-checked", "true");
      expect(motion.getByRole("radio", { name: "Gimbal" })).toHaveAttribute("title", "On a gimbal or stabilized");
      await user.click(motion.getByRole("radio", { name: "Handheld" }));
      expect(a.patchCamera).toHaveBeenCalledWith("p1", "c1", { motion: "mobile" });
    });
  });



  describe("next-step strip", () => {
    it("explains a disabled Continue, and counts previews without waiting for one of footage that plays", async () => {
      a.getProject.mockResolvedValue(
        set012({ cameras: [cam("Cam 1", [rec("r1", { proxy_path: null }), rec("r2")], "c1")], sync: { r2: sync("ok") } }),
      );
      a.projectJobs.mockResolvedValue([job("jp", { kind: "proxy", target: "r1" })]);
      renderScreen();
      const btn = await screen.findByRole("button", { name: "Next: Sync" });
      expect(btn).toBeDisabled();
      expect(btn).toHaveAccessibleDescription("Waiting on 1 sync");
      expect(screen.getByText("Previews 1 of 2")).toBeInTheDocument();
      expect(screen.getByText("In time 1 of 2")).toBeInTheDocument();
    });

    it("enables Continue when everything has a proxy and a sync result, and goes to Sync", async () => {
      renderScreen();
      const btn = await screen.findByRole("button", { name: "Next: Sync" });
      expect(btn).toBeEnabled();
      await userEvent.click(btn);
      expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/sync");
    });

    it("with every recording in time and nothing to look at, Next goes straight to Drops", async () => {
      const p = set012();
      a.getProject.mockResolvedValue({ ...p, sync: Object.fromEntries(Object.keys(p.sync).map((id) => [id, { ...sync("ok"), windows: [{ rec_t: 10, offset_s: 0, score: 0.9, inlier: true }] }])) } as typeof p);
      renderScreen();
      const btn = await screen.findByRole("button", { name: "Next: Drops" });
      expect(btn).toBeEnabled();
      await userEvent.click(btn);
      expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/drops");
    });

    it("Cmd+Enter continues when enabled", async () => {
      renderScreen();
      await screen.findByRole("region", { name: "Cam 2" });
      await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
      expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/sync");
    });

    it("lets a skipped offline recording through", async () => {
      a.getProject.mockResolvedValue(
        set012({ cameras: [cam("Cam 1", [rec("r1"), rec("r9", { offline: true, proxy_path: null })], "c1")], sync: { r1: sync("ok") } }),
      );
      renderScreen();
      expect(await screen.findByRole("button", { name: "Next: Sync" })).toBeEnabled();
      expect(screen.getByText("1 offline recording skipped")).toBeInTheDocument();
      expect(screen.getByText("Offline. Connect the drive with /Volumes/T7/Sets/012.")).toBeInTheDocument();
    });
  });

  describe("master audio", () => {
    const noMaster = () => set012({ master_audio: null, cameras: [cam("Cam 1", [rec("r1")], "c1")], sync: {} });

    it("unset: primary choose button, picks audio, sets it and re-syncs recordings with a proxy and no sync", async () => {
      a.getProject.mockResolvedValue(noMaster());
      a.pick.mockResolvedValue({ paths: ["/Volumes/T7/#012/#012 Master.wav"] });
      a.setMaster.mockResolvedValue(set012({ cameras: [cam("Cam 1", [rec("r1")], "c1")], sync: {} }));
      a.resync.mockResolvedValue([]);
      renderScreen();
      const choose = (await masterCard()).getByRole("button", { name: "Choose music…" });
      // the strip owns the one primary; the card's own button is secondary
      expect(choose).not.toHaveClass("primary");
      expect(strip().getByRole("button", { name: "Choose music…" })).toHaveClass("primary");
      expect(strip().getByText("Add your music.")).toBeInTheDocument();
      await userEvent.click(choose);
      expect(a.pick).toHaveBeenCalledWith("audio");
      await waitFor(() => expect(a.setMaster).toHaveBeenCalledWith("p1", "/Volumes/T7/#012/#012 Master.wav"));
      await waitFor(() => expect(a.resync).toHaveBeenCalledWith("p1"));
    });

    it("a cancelled picker does nothing", async () => {
      a.getProject.mockResolvedValue(noMaster());
      a.pick.mockResolvedValue({ paths: [] });
      renderScreen();
      const m = await masterCard();
      await userEvent.click(m.getByRole("button", { name: "Choose music…" }));
      await waitFor(() => expect(m.getByRole("button", { name: "Choose music…" })).toBeEnabled());
      expect(a.setMaster).not.toHaveBeenCalled();
    });

    it("shows busy text and the Finder hint while the picker is open", async () => {
      a.getProject.mockResolvedValue(noMaster());
      let finish: (v: { paths: string[] }) => void = () => {};
      a.pick.mockReturnValue(new Promise((r) => (finish = r)));
      renderScreen();
      await userEvent.click((await masterCard()).getByRole("button", { name: "Choose music…" }));
      expect(screen.getByRole("button", { name: "Waiting for Finder…" })).toBeDisabled();
      expect(screen.getByText("The Finder picker may be behind this window.")).toBeInTheDocument();
      await act(async () => finish({ paths: [] }));
    });

    it("the file already in use, picked again: no replace warning (the engine keeps an unchanged master's sync)", async () => {
      a.pick.mockResolvedValue({ paths: ["/Volumes/T7/Sets/012/master.wav"] });
      a.setMaster.mockResolvedValue(set012());
      renderScreen();
      const user = userEvent.setup();
      await screen.findByRole("region", { name: "Cam 1" });
      await masterMenu("Replace…", user);
      await waitFor(() => expect(a.setMaster).toHaveBeenCalledWith("p1", "/Volumes/T7/Sets/012/master.wav"));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("set: shows details and asks before replacing; focus starts on Cancel", async () => {
      a.pick.mockResolvedValue({ paths: ["/new/Master 2.wav"] });
      a.setMaster.mockResolvedValue(set012());
      a.resync.mockResolvedValue([]);
      renderScreen();
      const user = userEvent.setup();
      await screen.findByRole("region", { name: "Cam 1" });
      expect(screen.getByText("master.wav")).toBeInTheDocument();
      await masterMenu("Replace…", user);
      const dlg = await screen.findByRole("dialog", { name: "Replace the music with Master 2.wav?" });
      expect(
        within(dlg).getByText(
          "Every sync result is cleared, including moves and start times set by hand. All 2 recordings will be lined up with the new file. Your footage files are not touched.",
        ),
      ).toBeInTheDocument();
      expect(within(dlg).getByRole("button", { name: "Cancel" })).toHaveFocus();
      expect(a.setMaster).not.toHaveBeenCalled();
      await user.click(within(dlg).getByRole("button", { name: "Replace and re-sync" }));
      await waitFor(() => expect(a.setMaster).toHaveBeenCalledWith("p1", "/new/Master 2.wav"));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    });

    it("a camera whose drive is away isn't counted ready", async () => {
      a.getProject.mockResolvedValue(
        set012({ cameras: [cam("Cam 1", [rec("r1")], "c1"), cam("Cam 2", [rec("r9", { offline: true })], "c2")], sync: { r1: sync("ok"), r9: sync("ok") } }),
      );
      renderScreen();
      expect(await screen.findByText("1 of 2 cameras ready")).toBeInTheDocument();
    });

    it("replace: says offline recordings wait for their drive", async () => {
      a.getProject.mockResolvedValue(
        set012({ cameras: [cam("Cam 1", [rec("r1"), rec("r9", { offline: true })], "c1")], sync: { r1: sync("ok"), r9: sync("manual") } }),
      );
      a.pick.mockResolvedValue({ paths: ["/new/Master 2.wav"] });
      renderScreen();
      const user = userEvent.setup();
      await screen.findByRole("region", { name: "Cam 1" });
      await masterMenu("Replace…", user);
      const dlg = await screen.findByRole("dialog", { name: "Replace the music with Master 2.wav?" });
      expect(
        within(dlg).getByText(
          "Every sync result is cleared, including moves and start times set by hand. 1 recording will be lined up with the new file. 1 offline recording waits until you connect its drive and sync it. Your footage files are not touched.",
        ),
      ).toBeInTheDocument();
    });

    it("replace: says song map edits are kept with the old music", async () => {
      a.getProject.mockResolvedValue(
        set012({
          analysis_overrides: { drops_added: [{ t: 60 }], names: [{ target: "song", t: 5, name: "Opener" }], drops_removed: [] },
        }),
      );
      a.pick.mockResolvedValue({ paths: ["/new/Master 2.wav"] });
      renderScreen();
      const user = userEvent.setup();
      await screen.findByRole("region", { name: "Cam 1" });
      await masterMenu("Replace…", user);
      const dlg = await screen.findByRole("dialog", { name: "Replace the music with Master 2.wav?" });
      expect(dlg).toHaveTextContent("Your 2 song map edits are kept with the old music and come back if you switch back.");
    });

    it("replace: no edits, no edits sentence", async () => {
      a.getProject.mockResolvedValue(set012({ analysis_overrides: { drops_added: [] } }));
      a.pick.mockResolvedValue({ paths: ["/new/Master 2.wav"] });
      renderScreen();
      const user = userEvent.setup();
      await screen.findByRole("region", { name: "Cam 1" });
      await masterMenu("Replace…", user);
      const dlg = await screen.findByRole("dialog", { name: "Replace the music with Master 2.wav?" });
      expect(dlg).not.toHaveTextContent("song map edit");
    });

    it("saves the project format straight away from side-by-side choices; the cameras' own rate is named on hover", async () => {
      const one = (settings = { width: 3840, height: 2160, fps: { num: 30000, den: 1001 } }) =>
        set012({ cameras: [cam("Cam 1", [rec("r1")], "c1")], sync: { r1: sync("ok") }, settings });
      a.getProject.mockResolvedValue(one());
      a.patchSettings.mockImplementation(async () => {
        a.getProject.mockResolvedValue(one({ width: 3840, height: 2160, fps: { num: 25, den: 1 } }));
        return set012();
      });
      renderScreen();
      await screen.findByRole("region", { name: "Cam 1" });
      await masterMenu("Project format…");
      const rate = within(screen.getByRole("radiogroup", { name: "Frame rate" }));
      expect(rate.getByRole("radio", { name: "29.97" })).toHaveAttribute("title", "Most of your cameras");
      await userEvent.click(rate.getByRole("radio", { name: "25" }));
      expect(a.patchSettings).toHaveBeenCalledWith("p1", { fps: { num: 25, den: 1 } });
      await userEvent.click(within(screen.getByRole("radiogroup", { name: "Resolution" })).getByRole("radio", { name: "1080p" }));
      expect(a.patchSettings).toHaveBeenCalledWith("p1", { width: 1920, height: 1080 });
      await waitFor(() => expect(within(screen.getByRole("radiogroup", { name: "Frame rate" })).getByRole("radio", { name: "25" })).toHaveAttribute("aria-checked", "true"));
    });

    it("a music file that is missing says so", async () => {
      a.getProject.mockResolvedValue(set012({ master_offline: true }));
      renderScreen();
      await screen.findByRole("region", { name: "Cam 1" });
      expect(within(screen.getByRole("region", { name: "Music" })).getByText("File missing").querySelector(".status-dot")).toHaveClass("failed");
    });
  });

  describe("cameras", () => {
    it("empty project invites adding a camera, which focuses the label editor", async () => {
      a.getProject.mockResolvedValueOnce(set012({ cameras: [], sync: {} }));
      a.addCamera.mockResolvedValue(cam("Cam 1", [], "c9"));
      renderScreen();
      expect(await screen.findByText("No cameras yet")).toBeInTheDocument();
      expect(screen.getAllByRole("button", { name: "Add camera" })).toHaveLength(1);
      a.getProject.mockResolvedValue(set012({ cameras: [cam("Cam 1", [], "c9")], sync: {} }));
      await userEvent.click(strip().getByRole("button", { name: "Add camera" }));
      expect(a.addCamera).toHaveBeenCalledWith("p1");
      expect(await screen.findByLabelText("Camera name")).toHaveFocus();
    });

    it("a camera added and never touched is removed again on leaving Import; one that was given a role stays", async () => {
      const empty = { ...cam("Cam 3", [], "c3"), role: "other" };
      const kept = { ...cam("Cam 4", [], "c4"), role: "other" };
      a.addCamera.mockResolvedValueOnce(empty).mockResolvedValueOnce(kept);
      a.deleteCamera.mockResolvedValue(out1);
      a.patchCamera.mockResolvedValue(kept);
      a.getProject.mockResolvedValue(set012({ cameras: [cam("Cam 1", [rec("r1")], "c1"), empty, kept] }));
      const view = renderScreen();
      await screen.findByRole("region", { name: "Cam 1" });
      const add = () => userEvent.click(screen.getAllByRole("button", { name: "Add camera" })[0]);
      await add();
      await add();
      // Cam 4 gets a role: it has been touched
      await userEvent.click(within(screen.getByRole("region", { name: "Cam 4" })).getByRole("radio", { name: "Crowd" }));
      expect(a.deleteCamera).not.toHaveBeenCalled();
      view.unmount();
      await waitFor(() => expect(a.deleteCamera).toHaveBeenCalledWith("p1", "c3"));
      expect(a.deleteCamera).toHaveBeenCalledTimes(1);
    });

    it("the role is asked for on the card: nothing lit and a quiet prompt until one is picked, Other included", async () => {
      a.getProject.mockResolvedValue(set012({ cameras: [{ ...cam("Cam 1", [rec("r1")], "c1"), role: "other" }, cam("Cam 2", [gp()], "c2")] }));
      a.patchCamera.mockResolvedValue(cam("Cam 1", [], "c1"));
      renderScreen();
      const c = within(await screen.findByRole("region", { name: "Cam 1" }));
      const tiles = c.getByRole("radiogroup", { name: "Camera role" });
      expect(within(tiles).queryByRole("radio", { checked: true })).toBeNull();
      expect(c.getByText("Choose what this camera shows")).toBeInTheDocument();
      expect(tiles).toHaveAccessibleDescription("Choose what this camera shows");
      // a camera that has a role shows no prompt
      expect(within(screen.getByRole("region", { name: "Cam 2" })).queryByText("Choose what this camera shows")).toBeNull();
      // Other is a real choice once picked: no save needed (it already is "other"), and it stays picked on this Mac
      await userEvent.click(within(tiles).getByRole("radio", { name: "Other" }));
      expect(within(tiles).getByRole("radio", { name: "Other" })).toBeChecked();
      expect(c.queryByText("Choose what this camera shows")).toBeNull();
      expect(a.patchCamera).not.toHaveBeenCalled();
    });

    it("a camera nobody named takes the name of the folder its footage is in", async () => {
      const fresh = { ...cam("Cam 3", [], "c3"), role: "other" };
      a.getProject.mockResolvedValue(set012({ cameras: [cam("Cam 1", [rec("r1")], "c1"), fresh] }));
      a.pick.mockResolvedValue({ paths: ["/Volumes/T7/SET 014/GOPRO 2"] });
      a.importFiles.mockResolvedValue(job("ji", { kind: "import", target: "c3", status: "queued" }));
      a.patchCamera.mockResolvedValue(fresh);
      renderScreen();
      const c = within(await screen.findByRole("region", { name: "Cam 3" }));
      await userEvent.click(c.getByRole("button", { name: "Add folder…" }));
      await waitFor(() => expect(a.importFiles).toHaveBeenCalledWith("p1", "c3", ["/Volumes/T7/SET 014/GOPRO 2"]));
      await waitFor(() => expect(a.patchCamera).toHaveBeenCalledWith("p1", "c3", { label: "GOPRO 2" }));
    });

    it("Shift+A adds a camera", async () => {
      a.addCamera.mockResolvedValue(cam("Cam 3", [], "c3"));
      renderScreen();
      await screen.findByRole("region", { name: "Cam 1" });
      await userEvent.keyboard("a"); // no Shift: nothing
      expect(a.addCamera).not.toHaveBeenCalled();
      await userEvent.keyboard("{Shift>}A{/Shift}");
      expect(a.addCamera).toHaveBeenCalled();
    });

    it("a camera with no footage shows its own empty state: its add buttons, out in the open", async () => {
      a.getProject.mockResolvedValue(set012({ cameras: [cam("Cam 3", [], "c3")], sync: {} }));
      renderScreen();
      const c = within(await screen.findByRole("region", { name: "Cam 3" }));
      expect(c.getByText("No footage").closest(".cam-status")).toHaveClass("tone-muted");
      expect(c.getByRole("button", { name: "Add files…" })).toBeInTheDocument();
      expect(c.getByRole("button", { name: "Add folder…" })).toBeInTheDocument();
    });

    it("Add files (⋯) picks and imports; the add items wait while Finder is open; cancel does nothing", async () => {
      a.importFiles.mockResolvedValue(job("j9", { kind: "import", target: "c1" }));
      let finish: (v: { paths: string[] }) => void = () => {};
      a.pick.mockReturnValue(new Promise((r) => (finish = r)));
      renderScreen();
      const user = userEvent.setup();
      const c = within(await screen.findByRole("region", { name: "Cam 1" }));
      await camMenu(c, "Cam 1", "Add files…", user);
      expect(c.getByText("The Finder picker may be behind this window.")).toBeInTheDocument();
      await user.click(c.getByRole("button", { name: "Actions for Cam 1" }));
      expect(c.getByRole("menuitem", { name: "Add files…" })).toBeDisabled();
      expect(c.getByRole("menuitem", { name: "Add folder…" })).toBeDisabled();
      await user.keyboard("{Escape}");
      await act(async () => finish({ paths: ["/a/GX010021.MP4", "/a/GX020021.MP4"] }));
      expect(a.pick).toHaveBeenCalledWith("files");
      expect(a.importFiles).toHaveBeenCalledWith("p1", "c1", ["/a/GX010021.MP4", "/a/GX020021.MP4"]);
      a.pick.mockResolvedValue({ paths: [] });
      await camMenu(c, "Cam 1", "Add folder…", user);
      await waitFor(() => expect(c.queryByText("The Finder picker may be behind this window.")).toBeNull());
      expect(a.pick).toHaveBeenLastCalledWith("folder");
      expect(a.importFiles).toHaveBeenCalledTimes(1);
    });

    it("pasting a path imports it; a missing path says so under the field", async () => {
      a.importFiles.mockRejectedValueOnce(new ApiError(400, "not_found", "/Volumes/T7/nope")).mockResolvedValue(job("j9", { kind: "import", target: "c1" }));
      renderScreen();
      const c = within(await screen.findByRole("region", { name: "Cam 1" }));
      expect(c.queryByLabelText("Path for Cam 1")).not.toBeInTheDocument();
      await camMenu(c, "Cam 1", "Paste a path…");
      const input = c.getByLabelText("Path for Cam 1");
      expect(input).toHaveFocus();
      await userEvent.type(input, "/Volumes/T7/nope{Enter}");
      const err = await c.findByText("No file or folder at /Volumes/T7/nope. Check the drive is connected and the path has no quotes.");
      expect(err).toHaveAttribute("role", "alert");
      expect(input).toHaveAccessibleDescription(err.textContent!);
      await userEvent.clear(input);
      await userEvent.type(input, "/Volumes/T7/GOPRO 1{Enter}");
      expect(a.importFiles).toHaveBeenLastCalledWith("p1", "c1", ["/Volumes/T7/GOPRO 1"]);
      await waitFor(() => expect(c.queryByLabelText("Path for Cam 1")).not.toBeInTheDocument());
      expect(c.getByRole("button", { name: "Actions for Cam 1" })).toHaveFocus();
    });

    it("Esc in the revealed path field folds it and returns focus to the camera's ⋯", async () => {
      renderScreen();
      const user = userEvent.setup();
      const c = within(await screen.findByRole("region", { name: "Cam 1" }));
      await camMenu(c, "Cam 1", "Paste a path…", user);
      await user.type(c.getByLabelText("Path for Cam 1"), "/x{Escape}");
      expect(c.queryByLabelText("Path for Cam 1")).not.toBeInTheDocument();
      expect(c.getByRole("button", { name: "Actions for Cam 1" })).toHaveFocus();
    });

    it("a camera with no recordings shows the path field straight away", async () => {
      a.getProject.mockResolvedValue(set012({ cameras: [cam("Cam 3", [], "c3")], sync: {} }));
      renderScreen();
      const c = within(await screen.findByRole("region", { name: "Cam 3" }));
      expect(c.getByLabelText("Path for Cam 3")).toBeInTheDocument();
      expect(c.queryByRole("button", { name: "Paste a path…" })).not.toBeInTheDocument();
    });

    it("an import in progress shows its progress; the card says it is reading", async () => {
      a.projectJobs.mockResolvedValue([job("j1", { kind: "import", target: "c1", progress: 0.4, message: "Reading 14 files…" })]);
      renderScreen();
      const c = within(await screen.findByRole("region", { name: "Cam 1" }));
      expect(c.getByText("Reading 14 files…")).toBeInTheDocument();
      expect(c.getByText("Reading files").closest(".cam-status")).toHaveClass("tone-running");
    });

    it("a failed import says so in plain words, keeps the engine text under Details, and Try again re-runs the same paths", async () => {
      a.importFiles.mockResolvedValue(job("j9", { kind: "import", target: "c1", status: "queued" }));
      a.pick.mockResolvedValue({ paths: ["/a/GX010021.MP4"] });
      renderScreen();
      const c = within(await screen.findByRole("region", { name: "Cam 1" }));
      await camMenu(c, "Cam 1", "Add files…");
      await waitFor(() => expect(a.importFiles).toHaveBeenCalledTimes(1));
      const failed = job("j9", { kind: "import", target: "c1", status: "failed", error: "ffprobe exited 1" });
      a.projectJobs.mockResolvedValue([failed]);
      act(() => emit({ type: "job", job: failed }));
      expect(await c.findByText("Couldn't read the footage. Try again.")).toBeInTheDocument();
      // the raw engine text only under Details (20)
      const raw = c.getByText("ffprobe exited 1", { selector: "pre" });
      expect(raw).not.toBeVisible();
      await userEvent.click(within(c.getByRole("alert")).getByText("Details"));
      expect(raw).toBeVisible();
      expect(c.getAllByText(/ffprobe exited 1/)).toHaveLength(1);
      await userEvent.click(c.getByRole("button", { name: "Try again" }));
      expect(a.importFiles).toHaveBeenCalledTimes(2);
      expect(a.importFiles).toHaveBeenLastCalledWith("p1", "c1", ["/a/GX010021.MP4"]);
    });

    it("a failed import with no known paths maps the reason and asks to add the files again (20)", async () => {
      a.projectJobs.mockResolvedValue([job("j9", { kind: "import", target: "c1", status: "failed", error: "JobError: no media files found", error_code: "no_media" })]);
      renderScreen();
      const c = within(await screen.findByRole("region", { name: "Cam 1" }));
      expect(c.getByRole("alert")).toHaveTextContent("Couldn't read the footage: there are no video files there. Add the files again.");
      expect(c.queryByRole("button", { name: "Try again" })).toBeNull();
    });

    it("a camera whose only import failed shows one short line and its ways forward, not the add form", async () => {
      a.getProject.mockResolvedValue(set012({ cameras: [cam("Cam 1", [rec("r1")], "c1"), cam("Broken Card", [], "c3")] }));
      a.projectJobs.mockResolvedValue([job("j9", { kind: "import", target: "c3", status: "failed", error: "JobError: no readable media files: GX019999.MP4", error_code: "unreadable" })]);
      renderScreen();
      const c = within(await screen.findByRole("region", { name: "Broken Card" }));
      const alert = c.getByRole("alert");
      expect(alert).toHaveTextContent(/^Couldn't read these files\./);
      expect(within(alert).getByRole("button", { name: "Choose other files…" })).toBeInTheDocument();
      // the reason and the engine's text sit under Details
      expect(c.getByText("JobError: no readable media files: GX019999.MP4", { selector: "pre" })).not.toBeVisible();
      // no add form: no Add files / Add folder pair and no path field until asked for
      expect(c.queryByRole("button", { name: "Add folder…" })).toBeNull();
      expect(c.queryByRole("textbox")).toBeNull();
      await userEvent.click(within(alert).getByRole("button", { name: "Paste a path" }));
      expect(c.getByRole("textbox")).toBeInTheDocument();
    });

    it("camera ⋯ menu moves with arrow keys", async () => {
      renderScreen();
      const user = userEvent.setup();
      await screen.findByRole("region", { name: "Cam 2" });
      await user.click(screen.getByRole("button", { name: "Actions for Cam 2" }));
      const menu = within(screen.getByRole("menu"));
      expect(menu.getByRole("menuitem", { name: "Add files…" })).toHaveFocus();
      const spy = vi.fn();
      window.addEventListener("keydown", spy);
      await user.keyboard("{ArrowDown}");
      expect(menu.getByRole("menuitem", { name: "Add folder…" })).toHaveFocus();
      await user.keyboard("{End}");
      window.removeEventListener("keydown", spy);
      expect(menu.getByRole("menuitem", { name: "Remove camera" })).toHaveFocus();
      expect(spy).not.toHaveBeenCalled(); // the menu's keys never reach the screen
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("menu")).toBeNull();
      expect(screen.getByRole("button", { name: "Actions for Cam 2" })).toHaveFocus();
    });

    it("a camera that couldn't be removed stays, and its row says so", async () => {
      a.deleteCamera.mockRejectedValue(new ApiError(500, "http_500", ""));
      renderScreen();
      await screen.findByRole("region", { name: "Cam 2" });
      await userEvent.click(screen.getByRole("button", { name: "Actions for Cam 2" }));
      await userEvent.click(screen.getByRole("menuitem", { name: "Remove camera" }));
      expect(await within(card("Cam 2")).findByRole("alert")).toHaveTextContent("Couldn't remove the camera. Try again.");
      expect(screen.queryByText("Removed Cam 2")).toBeNull();
    });
  });

  describe("recordings", () => {
    it("a failed preview is the camera's status; Details has every recording's own state", async () => {
      a.getProject.mockResolvedValue(
        set012({ cameras: [cam("Cam 1", [rec("r1", { proxy_path: null }), rec("r2", { proxy_path: null }), rec("r3")], "c1")], sync: { r3: sync("ok", 0.91) } }),
      );
      a.projectJobs.mockResolvedValue([
        job("p1", { kind: "proxy", target: "r1", progress: 0.62 }),
        job("p2", { kind: "proxy", target: "r2", status: "failed", error: "encoder busy" }),
      ]);
      renderScreen();
      const c = within(await screen.findByRole("region", { name: "Cam 1" }));
      expect(c.getByText("Preview failed").querySelector(".status-dot")).toHaveClass("failed");
      expect(c.getByText("Couldn't make Cam 1's preview.")).toBeInTheDocument();
      expect(c.getByText("BoothSync couldn't finish this. Try again.")).toBeInTheDocument(); // under its own Details
      await openDetails("Cam 1");
      expect(c.getByRole("progressbar", { name: "Preview for r1" })).toHaveAttribute("aria-valuenow", "62");
      expect(["Part 1", "Part 2", "Part 3"].map((n) => !!c.getByRole("heading", { name: n }))).toEqual([true, true, true]);
      expect(c.getByText("91% sure")).toBeInTheDocument();
    });

    it("a preview being made says how far it is, on the row", async () => {
      a.getProject.mockResolvedValue(set012({ cameras: [cam("Cam 1", [rec("r1", { proxy_path: null })], "c1")], sync: {} }));
      a.projectJobs.mockResolvedValue([job("p1", { kind: "proxy", target: "r1", progress: 0.4 })]);
      renderScreen();
      const c = within(await screen.findByRole("region", { name: "Cam 1" }));
      expect(c.getByText("Making preview 40%").querySelector(".status-dot")).toHaveClass("running");
    });

    it("a sync waits for the master when there is none", async () => {
      a.getProject.mockResolvedValue(set012({ master_audio: null, sync: {} }));
      renderScreen();
      await screen.findByRole("region", { name: "Cam 1" });
      expect(screen.getAllByText("Waits for the music").length).toBeGreaterThan(0);
    });

    it("asked whether a flat picture is log, the answer saves the color", async () => {
      a.setColor.mockResolvedValue(gp());
      renderScreen();
      const c = within(await screen.findByRole("region", { name: "Cam 2" }));
      expect(await c.findByText("Your answer makes this preview again (a few minutes).")).toBeInTheDocument();
      await userEvent.click(c.getByRole("button", { name: "Yes, it's log" }));
      expect(a.setColor).toHaveBeenCalledWith("p1", "r2", "gp_log");
      await userEvent.click(c.getByRole("button", { name: "No, normal color" }));
      expect(a.setColor).toHaveBeenLastCalledWith("p1", "r2", "standard");
    });

    it("warning buttons are the small button's height", () => {
      expect(appCss).toMatch(/\.warnings \.btn \{[^}]*height: var\(--ctl-h-sm\)/);
      expect(appCss).toMatch(/\.warnings li \{[^}]*align-items: center/);
    });

    it("a failed proxy says why in plain words, with the engine text under Details", async () => {
      a.getProject.mockResolvedValue(set012({ cameras: [cam("Cam 1", [rec("r1", { proxy_path: null })], "c1")], sync: {} }));
      a.projectJobs.mockResolvedValue([job("jf", { kind: "proxy", target: "r1", status: "failed", error: "[mov,mp4] moov atom not found\nInvalid argument", error_code: "cut_short" })]);
      renderScreen();
      const user = userEvent.setup();
      const c = within(await screen.findByRole("region", { name: "Cam 1" }));
      expect(c.getByText("Preview failed").querySelector(".status-dot")).toHaveClass("failed");
      expect(c.getByRole("button", { name: "Try again: preview for r1" })).toBeInTheDocument();
      const list = c.getByRole("list", { name: "Warnings for r1" });
      expect(within(list).getByText("Couldn't make Cam 1's preview.")).toBeInTheDocument();
      // why and what to do, then the engine's words, both under Details
      const why = within(list).getByText("The file looks cut short. It may not have finished copying from the card. Copy it again, then Try again.");
      const raw = within(list).getByText(/moov atom not found/, { selector: "pre" });
      expect(why).not.toBeVisible();
      expect(raw).not.toBeVisible();
      await user.click(within(list).getByText("Details"));
      expect(why).toBeVisible();
      expect(raw).toBeVisible();
      // the raw text is nowhere else
      expect(c.getAllByText(/moov atom/)).toHaveLength(1);
    });

    it("Details removes a recording at once, and says so with an Undo", async () => {
      a.deleteRecording.mockResolvedValue(out1);
      renderScreen();
      await screen.findByRole("region", { name: "Cam 2" });
      expect(a.getProject).toHaveBeenCalledTimes(1);
      await openDetails("Cam 2");
      await userEvent.click(screen.getByRole("button", { name: "Remove GX010044" }));
      expect(a.deleteRecording).toHaveBeenCalledWith("p1", "r2");
      expect(await screen.findByText("Removed GX010044")).toBeInTheDocument();
      await waitFor(() => expect(a.getProject).toHaveBeenCalledTimes(2));
    });


    it("a failed remove with an unknown engine error shows plain words, not the engine detail (11)", async () => {
      a.deleteRecording.mockRejectedValue(new ApiError(500, "boom", "Traceback: KeyError r2"));
      renderScreen();
      await screen.findByRole("region", { name: "Cam 2" });
      await openDetails("Cam 2");
      await userEvent.click(screen.getByRole("button", { name: "Remove GX010044" }));
      expect(await within(card("Cam 2")).findByText("Couldn't remove the recording. Try again.")).toBeInTheDocument();
      expect(screen.queryByText(/Traceback/)).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Remove GX010044" })).toBeEnabled();
    });

    it("a remove that worked says so, even if the refetch fails (8)", async () => {
      a.deleteRecording.mockResolvedValue(out1);
      renderScreen();
      await screen.findByRole("region", { name: "Cam 2" });
      a.getProject.mockRejectedValue(new ApiError(0, "network", "Failed to fetch"));
      await openDetails("Cam 2");
      await userEvent.click(screen.getByRole("button", { name: "Remove GX010044" }));
      expect(await screen.findByText("Removed GX010044")).toBeInTheDocument();
      expect(screen.queryByText(/Couldn't remove/)).toBeNull();
    });

    it("after a recording is removed, focus moves to its camera's ⋯ button (13)", async () => {
      a.deleteRecording.mockResolvedValue(out1);
      renderScreen();
      const user = userEvent.setup();
      await screen.findByRole("region", { name: "Cam 2" });
      a.getProject.mockResolvedValue(set012({ cameras: [cam("Cam 1", [rec("r1")], "c1"), cam("Cam 2", [], "c2")], sync: { r1: sync("ok", 0.91) } }));
      await openDetails("Cam 2", user);
      await user.click(screen.getByRole("button", { name: "Remove GX010044" }));
      await waitFor(() => expect(screen.queryByRole("button", { name: "Remove GX010044" })).toBeNull());
      await waitFor(() => expect(screen.getByRole("button", { name: "Actions for Cam 2" })).toHaveFocus());
    });

    it("failure-cell Try again buttons name their recording (9)", async () => {
      const set = gp();
      set.color_override = "gp_log";
      a.getProject.mockResolvedValue(
        set012({ cameras: [cam("Cam 1", [rec("r1", { proxy_path: null })], "c1"), cam("Cam 2", [set], "c2")], sync: { r1: sync("pending") } }),
      );
      a.projectJobs.mockResolvedValue([
        job("p1", { kind: "proxy", target: "r1", status: "failed", error: "x" }),
        job("s2", { kind: "sync", target: "r2", status: "failed", error: "y" }),
      ]);
      renderScreen();
      const c1 = within(await screen.findByRole("region", { name: "Cam 1" }));
      const tryProxy = c1.getByRole("button", { name: "Try again: preview for r1" });
      expect(tryProxy).toHaveTextContent("Try again");
      const c2 = within(screen.getByRole("region", { name: "Cam 2" }));
      expect(c2.getByRole("button", { name: "Try again: sync for GX010044" })).toHaveTextContent("Try again");
    });

    it("a failed job's Try again starts it again", async () => {
      a.projectJobs.mockResolvedValue([job("js", { kind: "sync", target: "r2", status: "failed", error: "boom" })]);
      a.retryJob.mockResolvedValue(job("js2", { kind: "sync", target: "r2", status: "queued" }));
      renderScreen();
      const user = userEvent.setup();
      await screen.findByRole("region", { name: "Cam 2" });
      await user.click(screen.getByRole("button", { name: "Try again: sync for GX010044" }));
      expect(a.retryJob).toHaveBeenCalledWith("js");
    });
  });

  describe("review fixes", () => {
    it("counts In time as ok and set-by-hand only, and links what needs a look; Continue stays enabled", async () => {
      renderScreen();
      expect(await screen.findByText("In time 1 of 2")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "1 needs a look" })).toHaveAttribute("href", "/p/p1/sync");
      expect(screen.getByRole("button", { name: "Next: Sync" })).toBeEnabled();
      expect(within(screen.getByRole("region", { name: "Cam 2" })).getByText("Needs a look").closest(".cam-status")).toHaveClass("tone-review");
    });

    it("shows manual rows without a confidence", async () => {
      a.getProject.mockResolvedValue(set012({ cameras: [cam("Cam 1", [rec("r1")], "c1")], sync: { r1: sync("manual", 0) } }));
      renderScreen();
      const c = within(await screen.findByRole("region", { name: "Cam 1" }));
      expect(c.getByText("Ready")).toBeInTheDocument(); // set by hand counts as synced
      await openDetails("Cam 1");
      expect(c.getByText("Set by hand")).toBeInTheDocument();
      expect(c.queryByText(/% sure/)).not.toBeInTheDocument();
    });

    it("a failed rebuild is not hidden behind the old proxy, and can be retried", async () => {
      a.projectJobs.mockResolvedValue([job("jf", { kind: "proxy", target: "r1", status: "failed", error: "encoder busy" })]);
      a.retryJob.mockResolvedValue(job("jf2", { kind: "proxy", target: "r1", status: "queued" }));
      renderScreen();
      const c = within(await screen.findByRole("region", { name: "Cam 1" }));
      expect(c.getByText("Preview failed").querySelector(".status-dot")).toHaveClass("failed");
      await openDetails("Cam 1");
      expect(fact(c, "Preview")).toHaveTextContent("Showing the previous one");
      await userEvent.click(c.getByRole("button", { name: "Try again: preview for r1" }));
      expect(a.retryJob).toHaveBeenCalledWith("jf");
      expect(await c.findByText("Waiting its turn")).toBeInTheDocument();
    });

    it("a failed sync shows Sync failed without a second Not synced badge", async () => {
      a.getProject.mockResolvedValue(set012({ cameras: [cam("Cam 1", [rec("r1")], "c1")], sync: {} }));
      a.projectJobs.mockResolvedValue([job("js", { kind: "sync", target: "r1", status: "failed", error: "no audio found" })]);
      renderScreen();
      const c = within(await screen.findByRole("region", { name: "Cam 1" }));
      expect(c.getByText("Sync failed").querySelector(".status-dot")).toHaveClass("failed");
      expect(c.queryByText("Not synced")).not.toBeInTheDocument();
      expect(c.getByText("Couldn't sync Cam 1.")).toBeInTheDocument();
      expect(c.getByRole("button", { name: "Try again: sync for r1" })).toBeInTheDocument();
    });

    it("shows Proxy queued at once after a color choice", async () => {
      a.setColor.mockResolvedValue(gp());
      renderScreen();
      const c = within(await screen.findByRole("region", { name: "Cam 2" }));
      await openDetails("Cam 2");
      await userEvent.click(c.getByRole("button", { name: "Yes, it's log" }));
      expect(await c.findByText("Waiting its turn")).toBeInTheDocument();
    });

    it("a recording whose drive is away says its file is missing, once, and what to connect", async () => {
      a.getProject.mockResolvedValue(set012({ cameras: [cam("Cam 1", [rec("r9", { offline: true, proxy_path: null })], "c1")], sync: {} }));
      renderScreen();
      const c = within(await screen.findByRole("region", { name: "Cam 1" }));
      expect(c.getAllByText("File missing")).toHaveLength(1);
      expect(c.getByText("Offline. Connect the drive with /Volumes/T7/Sets/012.")).toBeInTheDocument();
      expect(screen.getByText(/All recordings are offline\. Connect the drive\./)).toBeInTheDocument();
    });

    it("a camera with nothing wrong is one row: its size and length, and Ready", async () => {
      renderScreen();
      const c = within(await screen.findByRole("region", { name: "Cam 1" }));
      expect(c.getByText("4K, 1:40")).toBeInTheDocument();
      expect(c.getByText("Ready").closest(".cam-status")).toHaveClass("tone-ok");
      expect(c.queryByRole("list")).toBeEmptyDOMElement();
    });

    it("normalises a pasted path with quotes and escapes", async () => {
      a.importFiles.mockResolvedValue(job("j9", { kind: "import", target: "c1" }));
      renderScreen();
      const c = within(await screen.findByRole("region", { name: "Cam 1" }));
      await camMenu(c, "Cam 1", "Paste a path…");
      await userEvent.type(c.getByLabelText("Path for Cam 1"), "'/Volumes/T7/Sets/#012/Cam 1'{Enter}");
      expect(a.importFiles).toHaveBeenCalledWith("p1", "c1", ["/Volumes/T7/Sets/#012/Cam 1"]);
    });

    it("returns focus to the pencil button after Enter, and to the menu button after Esc", async () => {
      a.patchCamera.mockResolvedValue(cam("Cam 1", [], "c1"));
      renderScreen();
      const user = userEvent.setup();
      await screen.findByRole("region", { name: "Cam 1" });
      await user.click(screen.getByRole("button", { name: "Rename Cam 1" }));
      await user.type(screen.getByLabelText("Camera name"), "{Enter}");
      expect(within(card("Cam 1")).getByRole("button", { name: "Rename Cam 1" })).toHaveFocus();
      const menu = screen.getByRole("button", { name: "Actions for Cam 2" });
      await user.click(menu);
      await user.keyboard("{Escape}");
      expect(menu).toHaveFocus();
    });

    it("the strip's Add camera button is primary when the master is set and there are no cameras", async () => {
      a.getProject.mockResolvedValue(set012({ cameras: [], sync: {} }));
      renderScreen();
      expect(await screen.findByText("No cameras yet")).toBeInTheDocument();
      expect(strip().getByRole("button", { name: "Add camera" })).toHaveClass("primary");
      expect(screen.getAllByRole("button", { name: "Add camera" }).filter((b) => b.classList.contains("primary"))).toHaveLength(1);
    });

    it("names no frame rate as the cameras' own when there are no cameras", async () => {
      a.getProject.mockResolvedValue(set012({ cameras: [], sync: {} }));
      renderScreen();
      await screen.findByText("No cameras yet");
      await masterMenu("Project format…");
      const rate = within(screen.getByRole("radiogroup", { name: "Frame rate" }));
      expect(rate.getAllByRole("radio").filter((r) => r.getAttribute("title"))).toHaveLength(0);
    });
  });

  describe("master edge cases", () => {
    const needsSync = () => set012({ cameras: [cam("Cam 1", [rec("r1")], "c1")], sync: {} });

    it("replace: a failed resync still refetches, closes the dialog and offers Try again", async () => {
      a.pick.mockResolvedValue({ paths: ["/new/Master 2.wav"] });
      a.setMaster.mockResolvedValue(needsSync());
      a.resync.mockRejectedValueOnce(new ApiError(500, "boom", "The queue is full.")).mockResolvedValue([]);
      renderScreen();
      const user = userEvent.setup();
      await screen.findByRole("region", { name: "Cam 1" });
      const before = a.getProject.mock.calls.length;
      await masterMenu("Replace…", user);
      await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Replace and re-sync" }));
      expect(await screen.findByText("Music added, but sync didn't start. The queue is full.")).toBeInTheDocument();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(a.getProject.mock.calls.length).toBeGreaterThan(before);
      await user.click(within(screen.getByRole("alert")).getByRole("button", { name: "Try again" }));
      expect(a.resync).toHaveBeenCalledTimes(2);
      await waitFor(() => expect(screen.queryByText(/sync didn't start/)).not.toBeInTheDocument());
    });

    it("replace: the dialog button reads Replacing… while it works", async () => {
      a.pick.mockResolvedValue({ paths: ["/new/Master 2.wav"] });
      let done: (p: Project) => void = () => {};
      a.setMaster.mockReturnValue(new Promise((r) => (done = r)));
      renderScreen();
      const user = userEvent.setup();
      await screen.findByRole("region", { name: "Cam 1" });
      await masterMenu("Replace…", user);
      await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Replace and re-sync" }));
      expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Replacing…" })).toBeDisabled();
      await act(async () => done(set012()));
    });

    it("a pasted replacement path (from ⋯) survives Cancel and folds away after Replace, focus back on ⋯", async () => {
      a.setMaster.mockResolvedValue(set012());
      renderScreen();
      const user = userEvent.setup();
      await screen.findByRole("region", { name: "Cam 1" });
      const m = await masterCard();
      expect(m.queryByLabelText("Path to the new music")).toBeNull();
      await masterMenu("Paste a path…", user);
      const input = m.getByLabelText("Path to the new music");
      expect(input).toHaveFocus();
      await user.type(input, "/new/Master 2.wav{Enter}");
      await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel" }));
      expect(input).toHaveValue("/new/Master 2.wav");
      expect(a.setMaster).not.toHaveBeenCalled();
      await user.type(input, "{Enter}");
      await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Replace and re-sync" }));
      await waitFor(() => expect(m.queryByLabelText("Path to the new music")).toBeNull());
      expect(m.getByRole("button", { name: "Music actions" })).toHaveFocus();
    });

    it("the replacement path field folds on Esc, focus back on ⋯ (19)", async () => {
      renderScreen();
      const user = userEvent.setup();
      const m = await masterCard();
      await masterMenu("Paste a path…", user);
      await user.type(m.getByLabelText("Path to the new music"), "/x{Escape}");
      expect(m.queryByLabelText("Path to the new music")).toBeNull();
      expect(m.getByRole("button", { name: "Music actions" })).toHaveFocus();
    });

    it("with no master the path field shows straight away (19)", async () => {
      a.getProject.mockResolvedValue(set012({ master_audio: null, sync: {} }));
      renderScreen();
      const m = await masterCard();
      expect(m.getByLabelText("Path to the music")).toBeInTheDocument();
      expect(m.queryByRole("button", { name: "Music actions" })).toBeNull();
    });

    it("after a first master is pasted, focus lands on the master's ⋯, not the page", async () => {
      a.getProject.mockResolvedValueOnce(set012({ master_audio: null, sync: {} })).mockResolvedValue(set012());
      a.setMaster.mockResolvedValue(set012());
      a.resync.mockResolvedValue([]);
      const user = userEvent.setup();
      renderScreen();
      const m = await masterCard();
      await user.type(m.getByLabelText("Path to the music"), "/m.wav{Enter}");
      await waitFor(() => expect(within(screen.getByRole("region", { name: "Music" })).getByRole("button", { name: "Music actions" })).toHaveFocus());
    });

    it("the button reads Adding the music… (not Waiting for Finder) while the master is applied", async () => {
      a.getProject.mockResolvedValue(set012({ master_audio: null, cameras: [cam("Cam 1", [rec("r1")], "c1")], sync: {} }));
      a.pick.mockResolvedValue({ paths: ["/m.wav"] });
      let done: (p: Project) => void = () => {};
      a.setMaster.mockReturnValue(new Promise((r) => (done = r)));
      a.resync.mockResolvedValue([]);
      renderScreen();
      await userEvent.click((await masterCard()).getByRole("button", { name: "Choose music…" }));
      expect(await screen.findByRole("button", { name: "Adding the music…" })).toBeDisabled();
      expect(screen.queryByText("The Finder picker may be behind this window.")).not.toBeInTheDocument();
      await act(async () => done(needsSync()));
    });

    it("skips the auto-resync when a sync job is already active", async () => {
      a.getProject.mockResolvedValue(set012({ master_audio: null, cameras: [cam("Cam 1", [rec("r1")], "c1")], sync: {} }));
      a.pick.mockResolvedValue({ paths: ["/m.wav"] });
      a.setMaster.mockResolvedValue(needsSync());
      a.projectJobs.mockResolvedValue([job("js", { kind: "sync", target: "r1", status: "running" })]);
      renderScreen();
      const m = await masterCard();
      await userEvent.click(m.getByRole("button", { name: "Choose music…" }));
      await waitFor(() => expect(a.setMaster).toHaveBeenCalled());
      await waitFor(() => expect(m.getByRole("button", { name: "Choose music…" })).toBeEnabled());
      expect(a.resync).not.toHaveBeenCalled();
    });
  });

  describe("next-step strip branches", () => {
    const noMaster = () => set012({ master_audio: null, cameras: [cam("Cam 1", [rec("r1")], "c1")], sync: {} });
    const stuck = () =>
      set012({ cameras: [cam("Cam 1", [rec("r1", { proxy_path: null, files: ["/x/GX010001.MP4"] }), rec("r2", { proxy_path: null, files: ["/x/GX010002.MP4"] })], "c1")], sync: {} });
    const waiting = () => set012({ cameras: [cam("Cam 1", [rec("r1", { proxy_path: null }), rec("r2")], "c1")], sync: { r2: sync("ok") } });

    it("master: the strip's Choose music… opens the picker through the master card", async () => {
      a.getProject.mockResolvedValue(noMaster());
      a.pick.mockResolvedValue({ paths: [] });
      renderScreen();
      await screen.findByRole("region", { name: "Music" });
      expect(strip().getByText("Add your music.")).toBeInTheDocument();
      onePrimary();
      await userEvent.click(strip().getByRole("button", { name: "Choose music…" }));
      expect(a.pick).toHaveBeenCalledWith("audio");
    });

    it("camera: + Add camera adds one", async () => {
      a.getProject.mockResolvedValue(set012({ cameras: [], sync: {} }));
      a.addCamera.mockResolvedValue(cam("Cam 1", [], "c9"));
      renderScreen();
      await screen.findByText("No cameras yet");
      expect(strip().getByText("Add a camera's footage.")).toBeInTheDocument();
      onePrimary();
      await userEvent.click(strip().getByRole("button", { name: "Add camera" }));
      expect(a.addCamera).toHaveBeenCalledWith("p1");
    });

    it("restart: Start them processes every stuck recording", async () => {
      a.getProject.mockResolvedValue(stuck());
      a.processRecording.mockResolvedValue([]);
      renderScreen();
      await screen.findByRole("region", { name: "Cam 1" });
      expect(strip().getByText("2 recordings aren't being processed.")).toBeInTheDocument();
      onePrimary();
      const btn = strip().getByRole("button", { name: "Start them" });
      expect(btn).toHaveClass("primary");
      await userEvent.click(btn);
      expect(a.processRecording).toHaveBeenCalledWith("p1", "r1");
      expect(a.processRecording).toHaveBeenCalledWith("p1", "r2");
      expect(screen.queryByText(/Couldn't start/)).not.toBeInTheDocument();
      // every call came back with nothing queued: say so rather than do nothing (4)
      expect(await screen.findByRole("alert")).toHaveTextContent("Nothing to start: BoothSync has what it needs for these recordings.");
    });

    it("master offline: says to connect its drive, Continue disabled with the reason, no Start them (4)", async () => {
      a.getProject.mockResolvedValue({ ...stuck(), master_offline: true, master_drive_away: true });
      renderScreen();
      await screen.findByRole("region", { name: "Cam 1" });
      expect(strip().getByText("Connect the drive with your music.")).toBeInTheDocument();
      expect(strip().getByText("Syncing waits until BoothSync can read the music.")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Next: Sync" })).toBeDisabled();
      expect(screen.getByText("The music is offline")).toBeInTheDocument();
      expect(strip().queryByRole("button", { name: "Start them" })).toBeNull();
    });

    it("restart: one failure still starts the others and says which, in plain words", async () => {
      a.getProject.mockResolvedValue(stuck());
      a.processRecording.mockImplementation(async (_p, id) => {
        if (id === "r1") throw new Error("Traceback: boom");
        return [job("jn", { kind: "proxy", target: id, status: "queued" })];
      });
      renderScreen();
      await screen.findByRole("region", { name: "Cam 1" });
      await userEvent.click(strip().getByRole("button", { name: "Start them" }));
      expect(a.processRecording).toHaveBeenCalledWith("p1", "r2");
      expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't start GX010001.MP4. Try again.");
      expect(screen.queryByText(/Traceback/)).not.toBeInTheDocument();
    });

    it("restart: an engine error keeps the recording's name; an unknown code shows plain words, not the engine detail (11)", async () => {
      a.getProject.mockResolvedValue(stuck());
      a.processRecording.mockImplementation(async (_p, id) => {
        if (id === "r1") throw new ApiError(409, "x", "some detail");
        return [];
      });
      renderScreen();
      await screen.findByRole("region", { name: "Cam 1" });
      await userEvent.click(strip().getByRole("button", { name: "Start them" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't start GX010001.MP4. Try again.");
      expect(screen.queryByText(/some detail/)).not.toBeInTheDocument();
    });

    it("restart: a lost engine is said once, not per recording", async () => {
      a.getProject.mockResolvedValue(stuck());
      a.processRecording.mockRejectedValue(new ApiError(0, "network", ""));
      renderScreen();
      await screen.findByRole("region", { name: "Cam 1" });
      await userEvent.click(strip().getByRole("button", { name: "Start them" }));
      expect(a.processRecording).toHaveBeenCalledTimes(2);
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(ENGINE_LOST_COPY);
      expect(alert.textContent!.split(ENGINE_LOST_COPY)).toHaveLength(2);
      expect(alert).not.toHaveTextContent("Couldn't start");
    });

    it("restart: the error clears once nothing is stuck", async () => {
      a.getProject.mockResolvedValue(stuck());
      a.processRecording.mockImplementation(async (_p, id) => {
        if (id === "r1") throw new Error("boom");
        return [];
      });
      renderScreen();
      await screen.findByRole("region", { name: "Cam 1" });
      await userEvent.click(strip().getByRole("button", { name: "Start them" }));
      expect(await screen.findByText("Couldn't start GX010001.MP4. Try again.")).toBeInTheDocument();
      const live = [job("q1", { kind: "proxy", target: "r1", status: "queued" }), job("q2", { kind: "proxy", target: "r2", status: "queued" })];
      a.projectJobs.mockResolvedValue(live);
      act(() => live.forEach((j) => emit({ type: "job", job: j })));
      await waitFor(() => expect(screen.queryByText(/Couldn't start/)).not.toBeInTheDocument());
    });

    it("restart: a failed refetch afterwards still ends the busy state", async () => {
      a.getProject.mockResolvedValue(stuck());
      a.processRecording.mockResolvedValue([]);
      renderScreen();
      await screen.findByRole("region", { name: "Cam 1" });
      a.getProject.mockRejectedValue(new ApiError(0, "network", ""));
      await userEvent.click(strip().getByRole("button", { name: "Start them" }));
      await waitFor(() => expect(strip().getByRole("button", { name: "Start them" })).toBeEnabled());
    });

    it("restart: the jobs secondary opens the jobs list", async () => {
      a.getProject.mockResolvedValue(stuck());
      renderScreen();
      await screen.findByRole("region", { name: "Cam 1" });
      await userEvent.click(strip().getByRole("button", { name: "See the jobs list" }));
      expect(screen.getByRole("button", { name: /jobs/i, expanded: true })).toBeInTheDocument();
    });

    it("waiting: Continue disabled with its reason linked; review secondary links to Sync", async () => {
      a.getProject.mockResolvedValue(waiting());
      a.projectJobs.mockResolvedValue([job("jp", { kind: "proxy", target: "r1" }), job("js", { kind: "sync", target: "r1", status: "queued" })]);
      renderScreen();
      await screen.findByRole("region", { name: "Cam 1" });
      expect(strip().getByText("Syncing")).toBeInTheDocument();
      const btn = screen.getByRole("button", { name: "Next: Sync" });
      expect(btn).toBeDisabled();
      expect(btn).not.toHaveClass("primary"); // white only once it can be pressed
      expect(btn).toHaveAccessibleDescription("Waiting on 1 sync");
      expect(strip().getByRole("link", { name: "Check the 1 that is done" })).toHaveAttribute("href", "/p/p1/sync");
    });

    it("ready: Next: Sync is the one primary", async () => {
      renderScreen();
      await screen.findByRole("region", { name: "Cam 1" });
      expect(strip().getByText(/^\d+ cameras? ready$/)).toBeInTheDocument();
      const btn = screen.getByRole("button", { name: "Next: Sync" });
      expect(btn).toBeEnabled();
      expect(btn).not.toHaveAttribute("aria-describedby");
      onePrimary();
    });

    it("counts line: proxies, syncs, and one link for what needs a look or an offset", async () => {
      a.getProject.mockResolvedValue(
        set012({
          cameras: [cam("Cam 1", [rec("r1"), rec("r2"), rec("r3"), rec("r4", { proxy_path: null }), rec("r5", { proxy_path: null })], "c1")],
          sync: { r1: sync("ok"), r2: sync("manual"), r3: sync("needs_review") },
        }),
      );
      a.projectJobs.mockResolvedValue([job("p4", { kind: "proxy", target: "r4" }), job("p5", { kind: "proxy", target: "r5", status: "queued" })]);
      renderScreen();
      expect(await screen.findByText("Previews 3 of 5")).toBeInTheDocument();
      expect(screen.getByText("In time 2 of 5")).toBeInTheDocument();
      const link = screen.getByRole("link", { name: "1 needs a look" });
      expect(link).toHaveAttribute("href", "/p/p1/sync");
      expect(link).toHaveClass("counts-link");
      expect(screen.queryByText(/failed/)).not.toBeInTheDocument();
    });

    it("counts line: a needed offset joins the same link", async () => {
      a.getProject.mockResolvedValue(set012({ sync: { r1: sync("manual_required"), r2: sync("needs_review") } }));
      renderScreen();
      expect(await screen.findByRole("link", { name: "1 needs a look · 1 needs lining up" })).toHaveAttribute("href", "/p/p1/sync");
    });

    it("the counts link is at least --hit-min tall", () => {
      expect(appCss).toMatch(/\.counts-link\s*\{[^}]*min-height:\s*var\(--hit-min\)/);
    });

    it("the top line (title, progress, next step) is sticky inside the workspace", () => {
      expect(appCss).toMatch(/\.import-header\s*\{[^}]*position:\s*sticky/);
    });
  });

  describe("project format", () => {
    it("is folded away until the music's menu opens it", async () => {
      renderScreen();
      await screen.findByRole("region", { name: "Cam 1" });
      expect(screen.queryByRole("radiogroup", { name: "Resolution" })).toBeNull();
      await masterMenu("Project format…");
      expect(within(screen.getByRole("radiogroup", { name: "Resolution" })).getByRole("radio", { name: "4K" })).toHaveAttribute("title", "3840×2160");
      expect(screen.getByRole("radiogroup", { name: "Frame rate" })).toBeVisible();
      await masterMenu("Hide project format");
      expect(screen.queryByRole("radiogroup", { name: "Resolution" })).toBeNull();
    });
  });

  describe("tour", () => {
    beforeEach(() => localStorage.removeItem("boothsync:tour:import"));

    it("opens on a first visit; Skip tour remembers it", async () => {
      renderScreen();
      const card = await screen.findByRole("dialog", { name: "Music" });
      expect(card).toHaveTextContent("Step 1 of 3");
      expect(card.querySelectorAll(".tour-dots span")).toHaveLength(3);
      await userEvent.click(within(card).getByRole("button", { name: "Skip tour" }));
      expect(screen.queryByRole("dialog", { name: "Music" })).not.toBeInTheDocument();
      expect(localStorage.getItem("boothsync:tour:import")).not.toBeNull();
    });

    it("waits while the set folder's list is up: the cards it points at aren't there yet", async () => {
      a.getProject.mockResolvedValue(project({ master_audio: null, cameras: [], sync: {} }));
      a.pick.mockResolvedValue({ paths: ["/Volumes/T7/SET 014"] });
      a.sortFolder.mockResolvedValue({ folder: "/Volumes/T7/SET 014", master: { path: "/m/set.wav", duration_s: 2400 }, cameras: [], tracks: [], rooms: [], left_out: { long_audio: 0, unreadable: 0, over_limit: 0 } });
      renderScreen();
      await userEvent.click(within(await screen.findByRole("dialog", { name: "Music" })).getByRole("button", { name: "Skip tour" }));
      await userEvent.click(screen.getByRole("button", { name: "Choose set folder…" }));
      await screen.findByRole("region", { name: /Found in/ });
      await userEvent.click(screen.getByRole("button", { name: "Help" }));
      await userEvent.click(screen.getByRole("menuitem", { name: "Show the Import tour" }));
      expect(screen.queryByRole("dialog", { name: "Music" })).toBeNull();
    });

    it("walks the three steps, one short line each", () => {
      expect(IMPORT_TOUR.map((s) => [s.target, s.title])).toEqual([
        [".import-master", "Music"],
        [".cam-card, .import-empty", "One row per camera"],
        [".page-header", "What to do next"],
      ]);
      expect(IMPORT_TOUR.every((s) => s.body.length <= 90)).toBe(true);
    });

    it("step 2 anchors on the no-cameras panel when there are no cameras yet (14)", async () => {
      a.getProject.mockResolvedValue(set012({ cameras: [], sync: {} }));
      renderScreen();
      await screen.findByText("No cameras yet");
      expect(document.querySelector(IMPORT_TOUR[1].target)).toHaveClass("import-empty");
    });

    it("Help → Show the Import tour reopens it", async () => {
      localStorage.setItem("boothsync:tour:import", "1");
      renderScreen();
      await screen.findByRole("region", { name: "Cam 1" });
      expect(screen.queryByRole("dialog", { name: "Music" })).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Help" }));
      await userEvent.click(screen.getByRole("menuitem", { name: "Show the Import tour" }));
      expect(await screen.findByRole("dialog", { name: "Music" })).toBeInTheDocument();
    });

    it("while it is open, ⇧A, ⇧M and ⌘↵ do nothing", async () => {
      a.pick.mockResolvedValue({ paths: [] });
      renderScreen();
      await screen.findByRole("dialog", { name: "Music" });
      await userEvent.keyboard("{Shift>}A{/Shift}");
      await userEvent.keyboard("{Shift>}M{/Shift}");
      await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
      expect(a.addCamera).not.toHaveBeenCalled();
      expect(a.pick).not.toHaveBeenCalled();
      expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/import");
    });
  });

  describe("shortcuts with no layer open", () => {
    it("⇧A adds a camera, ⇧M opens the master picker, ⌘↵ continues", async () => {
      a.addCamera.mockResolvedValue(cam("Cam 3", [], "c3"));
      a.pick.mockResolvedValue({ paths: [] });
      renderScreen();
      await screen.findByRole("region", { name: "Cam 1" });
      await userEvent.keyboard("a"); // no Shift: nothing
      expect(a.addCamera).not.toHaveBeenCalled();
      await userEvent.keyboard("{Shift>}A{/Shift}");
      expect(a.addCamera).toHaveBeenCalled();
      await userEvent.keyboard("{Shift>}M{/Shift}");
      expect(a.pick).toHaveBeenCalledWith("audio");
      await waitFor(() => expect(within(screen.getByRole("region", { name: "Music" })).queryByText("Waiting for Finder…")).toBeNull());
      await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
      expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/sync");
    });
  });

  describe("states", () => {
    it("shows a skeleton while loading", () => {
      a.getProject.mockReturnValue(new Promise(() => {}));
      a.projectJobs.mockReturnValue(new Promise(() => {}));
      renderScreen();
      expect(screen.getByRole("status")).toHaveTextContent("Loading project");
      expect(document.querySelectorAll(".skeleton").length).toBeGreaterThan(4);
    });
  });
});
