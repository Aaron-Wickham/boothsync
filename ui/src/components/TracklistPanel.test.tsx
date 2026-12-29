import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { Project, Tracklist } from "../api/types";
import { job, project } from "../test/fixtures";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return { ...actual, removeTracklist: vi.fn(), restoreTracklist: vi.fn(), api: { setTracklist: vi.fn(), soundcloudStatus: vi.fn(), connectSoundcloud: vi.fn(), disconnectSoundcloud: vi.fn(), pick: vi.fn(), addTrackFiles: vi.fn(), uploadTrackFile: vi.fn(), getAnalysis: vi.fn(), patchOverrides: vi.fn() }, music: { settings: vi.fn(), tracks: vi.fn(), importHistory: vi.fn(), findInLibrary: vi.fn(), lookup: vi.fn(), lookupState: vi.fn() } };
});

import { api, music, removeTracklist, restoreTracklist } from "../api/client";
import { ToastProvider } from "../ui/Toast";
import { SettingStepsContext } from "../lib/settingSteps";
import { quiet } from "../test/quiet";
import TracklistPanel from "./TracklistPanel";

const a = vi.mocked(api);
const list = (over: Partial<Tracklist> = {}): Tracklist => ({
  tracks: [
    { artist: "Fred again..", title: "Delilah", t: null },
    { artist: "Disclosure", title: "Latch", t: null },
  ],
  source: "paste",
  complete: true,
  ...over,
});
const show = (p: Project, onChanged = vi.fn().mockResolvedValue(undefined)) => {
  render(
    <ToastProvider>
      <TracklistPanel project={p} readOnly={false} onChanged={onChanged} />
    </ToastProvider>,
  );
  return onChanged;
};

const OFF = { connected: false, key_help: "https://developers.soundcloud.com/docs/api/register-app" };
const mu = vi.mocked(music);
const SETTINGS = {
  learn_from_answers: true, library_folder: null as string | null, acoustid_key_set: false,
  learning: { enabled: true, answers: 0, positives: 0, projects: 0, trained_at: null, trained_on: 0, needed: 20, in_use: false, updating: false, share: 0 },
  library: { folder: null, indexed: 0, failed: 0 }, lookup: { ready: false, key_set: false, fpcalc: true, detail: null as string | null },
};
beforeEach(() => {
  vi.resetAllMocks();
  a.soundcloudStatus.mockResolvedValue(OFF);
  mu.settings.mockResolvedValue(SETTINGS);
  mu.tracks.mockResolvedValue({ tracks: [], alignment: null });
});

const rows = () => screen.getAllByRole("listitem").map((li) => li.textContent);
describe("what couldn't be read is said, with a way back", () => {
  it("the music settings", async () => {
    mu.settings.mockRejectedValueOnce(new ApiError(500, "boom", ""));
    show(project());
    const said = await screen.findByRole("alert");
    expect(said).toHaveTextContent("Couldn't load your music settings.");
    fireEvent.click(within(said).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
  it("where each track plays", async () => {
    mu.tracks.mockRejectedValueOnce(new ApiError(500, "boom", ""));
    show(project({ tracklist: list({ tracks: [{ artist: "A", title: "One", t: null, file: "/a.mp3", found_t: 5, found_by: "file" }] }) }));
    const said = await screen.findByRole("alert");
    expect(said).toHaveTextContent("Couldn't load where each track plays.");
    fireEvent.click(within(said).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});

const menuItem = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name: "Tracklist actions" }));
  fireEvent.click(await screen.findByRole("menuitem", { name }));
};

/** The empty card's "Add from…" menu: every other way to get a tracklist in. */
const openAddFrom = async () => fireEvent.click(await screen.findByRole("button", { name: "Add from…" }));
const addFrom = async (name: string) => {
  await openAddFrom();
  fireEvent.click(await screen.findByRole("menuitem", { name }));
  await quiet(); // what it asks for is answered
};
const closeMenu = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

describe("Tracklist", () => {
  it("a track with no time of its own shows where the song map starts the song it named", async () => {
    a.getAnalysis.mockResolvedValue({ songs: [{ id: "s1", start: 5, end: 280, bpm: 128, name: "Fred again.. – Delilah" }, { id: "s2", start: 288, end: 600, bpm: 128, name: "Disclosure – Latch" }] } as never);
    show(project({ tracklist: list() }));
    await waitFor(() => expect(rows()).toEqual(["0:05Fred again.. – Delilah", "4:48Disclosure – Latch"]));
    expect(screen.getAllByRole("listitem")[1]).toHaveAttribute("title", "Where the song map starts this song");
    // not found by listening: the count stays the plain number
    expect(screen.getByRole("heading", { name: /Tracklist/ })).toHaveTextContent(/^Tracklist 2$/);
  });

  it("shows each SoundCloud track at the time it was found by its sound; one not found is muted", async () => {
    show(project({ tracklist: list({ source: "https://soundcloud.com/x/sets/y", tracks: [
      { artist: "Q.TWO", title: "RRXL", t: null, waveform: [1, 2], found_t: 597 },
      { artist: "Palace By The Sea", title: "Alive", t: null, waveform: [1, 2], found_t: null },
      { artist: null, title: "Track 3", t: null },
    ] }) }));
    expect(screen.getByRole("heading", { name: /Tracklist/ })).toHaveTextContent("Tracklist 1/3");
    expect(rows()).toEqual(["9:57Q.TWO – RRXL", "–Palace By The Sea – Alive", "–Track 3"]);
    expect(screen.getAllByRole("listitem")[1]).toHaveClass("missing");
    expect(screen.getAllByRole("listitem")[1]).toHaveAttribute("title", "Not found in the set");
    await quiet();
  });

  it("is optional: says what it does in one line, and sends what was pasted", async () => {
    a.setTracklist.mockResolvedValue(list());
    const changed = show(project());
    expect(screen.getByRole("heading", { name: /Tracklist/ })).toHaveTextContent("Optional");
    expect(screen.getByText("Paste the tracks you played, or a SoundCloud link. The set splits into that many songs, each named.")).toBeInTheDocument();
    const use = screen.getByRole("button", { name: "Use this tracklist" });
    expect(use).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Tracks or link"), { target: { value: "Fred again.. - Delilah\nDisclosure - Latch" } });
    fireEvent.click(use);
    await waitFor(() => expect(a.setTracklist).toHaveBeenCalledWith("p1", { text: "Fred again.. - Delilah\nDisclosure - Latch" }));
    await waitFor(() => expect(changed).toHaveBeenCalled());
  });

  it("shows the saved list in order, times and names only; Edit puts it back as text with the times; Remove clears it", async () => {
    const saved = list({ tracks: [{ artist: "A", title: "x", t: 0 }, { artist: "B", title: "y", t: 754 }] });
    vi.mocked(removeTracklist).mockResolvedValue({ ok: true, removed: saved });
    vi.mocked(restoreTracklist).mockResolvedValue(saved);
    show(project({ tracklist: saved }));
    expect(screen.getByRole("heading", { name: /Tracklist/ })).toHaveTextContent("Tracklist 2");
    expect(screen.getByRole("heading", { name: /Tracklist/ })).not.toHaveTextContent("Optional");
    expect(rows()).toEqual(["0:00A – x", "12:34B – y"]);
    await menuItem("Edit…");
    expect(screen.getByLabelText("Tracks or link")).toHaveValue("0:00 A – x\n12:34 B – y");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    // Remove asks first (it can't be undone): Cancel is the safe default, the confirm is the danger button
    await menuItem("Remove tracklist…");
    const ask = screen.getByRole("dialog", { name: "Remove the tracklist?" });
    expect(ask).toHaveTextContent("The 2 tracks and where they play go. Songs go back to how they sound.");
    expect(within(ask).getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(removeTracklist).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(removeTracklist).not.toHaveBeenCalled();
    await menuItem("Remove tracklist…");
    const confirm = within(screen.getByRole("dialog", { name: "Remove the tracklist?" })).getByRole("button", { name: "Remove tracklist" });
    expect(confirm).toHaveClass("danger");
    fireEvent.click(confirm);
    await waitFor(() => expect(removeTracklist).toHaveBeenCalledWith("p1"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // and it can be taken back: the toast's Undo puts back exactly what the engine handed over
    expect(await screen.findByText("Tracklist removed")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(restoreTracklist).toHaveBeenCalledWith("p1", saved));
  });

  it("says when SoundCloud left names out, and shows the engine's reason when a list is refused", async () => {
    show(project({ tracklist: list({ source: "https://soundcloud.com/x/sets/y", complete: false }) }));
    expect(await screen.findByText(/^Only the first \d+ came$/)).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Connect SoundCloud…" })).toBeInTheDocument();
    expect(screen.queryByText(/SoundCloud shares only/)).toBeNull(); // the why is the line's tooltip
    await menuItem("Edit…");
    a.setTracklist.mockRejectedValue(new ApiError(400, "invalid_tracklist", "Couldn't reach SoundCloud. Check the connection, or paste the list instead."));
    fireEvent.click(screen.getByRole("button", { name: "Use this tracklist" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't reach SoundCloud");
  });

  it("connects SoundCloud with the user's key from the short-list line, then offers Read again (Disconnect lives in Settings)", async () => {
    a.connectSoundcloud.mockResolvedValue({ ...OFF, connected: true });
    a.setTracklist.mockResolvedValue(list());
    const link = "https://soundcloud.com/x/sets/y";
    show(project({ tracklist: list({ source: link, complete: false }) }));
    fireEvent.click(await screen.findByRole("button", { name: "Connect SoundCloud…" }));
    expect(screen.getByLabelText("Client ID")).toHaveFocus(); // opened below the fold: the first field is where he is
    expect(screen.getByRole("link", { name: "Get an API key" })).toHaveAttribute("href", OFF.key_help);
    expect(screen.getByLabelText("Client Secret")).toHaveAttribute("type", "password");
    fireEvent.change(screen.getByLabelText("Client ID"), { target: { value: "id1" } });
    fireEvent.change(screen.getByLabelText("Client Secret"), { target: { value: "s3" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(a.connectSoundcloud).toHaveBeenCalledWith("id1", "s3"));
    // connected: the key row goes, and the short-list line offers Read again
    fireEvent.click(await screen.findByRole("button", { name: "Read again" }));
    await waitFor(() => expect(a.setTracklist).toHaveBeenCalledWith("p1", { url: link }));
    expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull();
    a.setTracklist.mockClear();
    await menuItem("Read the playlist again");
    await waitFor(() => expect(a.setTracklist).toHaveBeenCalledWith("p1", { url: link }));
  });

  it("hides the SoundCloud row once connected and the list is whole", async () => {
    a.soundcloudStatus.mockResolvedValue({ ...OFF, connected: true });
    show(project({ tracklist: list({ source: "https://soundcloud.com/x/sets/y" }) }));
    await waitFor(() => expect(a.soundcloudStatus).toHaveBeenCalled());
    await Promise.resolve();
    expect(screen.queryByText("SoundCloud connected")).toBeNull();
    expect(screen.queryByRole("button", { name: "Connect SoundCloud…" })).toBeNull();
  });

  it("finds the track files: picks them, starts the job, shows its progress, then lists where each plays", async () => {
    a.pick.mockResolvedValue({ paths: ["/Users/me/Downloads/set"] });
    a.addTrackFiles.mockResolvedValue({ id: "j1" } as never);
    const p = project({ master_audio: { path: "/m.wav" } as never });
    const { rerender } = render(<TracklistPanel project={p} readOnly={false} onChanged={vi.fn()} />);
    await addFrom("Add track files…");
    await waitFor(() => expect(a.pick).toHaveBeenCalledWith("tracks"));
    await waitFor(() => expect(a.addTrackFiles).toHaveBeenCalledWith("p1", ["/Users/me/Downloads/set"]));
    const job = { id: "j1", kind: "tracks", project_id: "p1", target: null, status: "running", progress: 0.4, message: "Finding RRXL", error: null } as const;
    rerender(<TracklistPanel project={p} readOnly={false} onChanged={vi.fn()} jobs={[job]} />);
    expect(screen.getByRole("status")).toHaveTextContent("Finding RRXL · 40%");
    await openAddFrom();
    expect(await screen.findByRole("menuitem", { name: "Finding track files…" })).toBeDisabled();
    closeMenu();
    // a list being found stays as it is: no Edit or Remove until the finding is done
    const finding = project({ master_audio: { path: "/m.wav" } as never, tracklist: list() });
    rerender(<TracklistPanel project={finding} readOnly={false} onChanged={vi.fn()} jobs={[job]} />);
    fireEvent.click(screen.getByRole("button", { name: "Tracklist actions" }));
    expect(await screen.findByRole("menuitem", { name: "Edit…" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "Remove tracklist…" })).toBeDisabled();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    const done = project({ master_audio: { path: "/m.wav" } as never, tracklist: list({ tracks: [
      { artist: "Q.TWO", title: "RRXL", t: null, file: "/x/ttml.mp3", found_t: 664, found_by: "file" },
      { artist: "B", title: "y", t: null, file: "/x/y.mp3", found_t: 100, found_by: "file" },
    ] }) });
    rerender(<TracklistPanel project={done} readOnly={false} onChanged={vi.fn()} jobs={[{ ...job, status: "done", progress: 1 }]} />);
    expect(screen.getByRole("heading", { name: /Tracklist/ })).toHaveTextContent("Tracklist 2/2");
    expect(rows()).toEqual(["1:40B – y", "11:04Q.TWO – RRXL"]);
    expect(screen.getAllByRole("listitem")[1]).toHaveAttribute("title", "Placed by its file");
    fireEvent.click(screen.getByRole("button", { name: "Tracklist actions" }));
    expect(await screen.findByRole("menuitem", { name: "Add more track files…" })).toBeEnabled();
  });

  it("names the track files that play nowhere in the set, and counts them", async () => {
    const tracks = [{ artist: "jWave", title: "Don't Stop", t: null, file: "/m/a.mp3", found_t: 794, found_by: "file" as const }];
    const not_found = [{ artist: "Dale Howard", title: "Dale Howard - Reckonize", t: null, file: "/m/b.mp3" }];
    show(project({ tracklist: list({ tracks, not_found, source: "files" }) }));
    expect(screen.getByRole("heading", { name: "Tracklist 1/2" })).toBeInTheDocument();
    const lost = screen.getByRole("region", { name: "Not found in the set" });
    expect(within(lost).getByText("Dale Howard – Reckonize")).toBeInTheDocument();
    await quiet();
  });

  it("dropped track files are copied into the project, then found; anything else is refused with what to drop", async () => {
    a.uploadTrackFile.mockImplementation(async (_id: string, f: File) => ({ path: `/p/tracks/${f.name}` }));
    a.addTrackFiles.mockResolvedValue({ id: "j" } as never);
    render(<TracklistPanel project={project({ master_audio: { path: "/m.wav" } as never })} readOnly={false} onChanged={vi.fn()} />);
    const zone = screen.getByRole("region", { name: /Tracklist/ });
    const mp3 = new File(["x"], "A - One.mp3");
    const txt = new File(["x"], "notes.txt");
    fireEvent.drop(zone, { dataTransfer: { items: [], files: [mp3, txt] } });
    await waitFor(() => expect(a.addTrackFiles).toHaveBeenCalledWith("p1", ["/p/tracks/A - One.mp3"]));
    expect(a.uploadTrackFile).toHaveBeenCalledTimes(1);
    fireEvent.drop(zone, { dataTransfer: { items: [], files: [txt] } });
    expect(await screen.findByRole("alert")).toHaveTextContent("No audio files there.");
  });

  it("a dropped folder's videos aren't taken as tracks", async () => {
    a.uploadTrackFile.mockImplementation(async (_id: string, f: File) => ({ path: `/p/tracks/${f.name}` }));
    a.addTrackFiles.mockResolvedValue({ id: "j" } as never);
    render(<TracklistPanel project={project({ master_audio: { path: "/m.wav" } as never })} readOnly={false} onChanged={vi.fn()} />);
    const zone = screen.getByRole("region", { name: /Tracklist/ });
    const entry = (f: File) => ({ isFile: true, isDirectory: false, name: f.name, file: (ok: (f: File) => void) => ok(f) });
    const kids = [entry(new File(["x"], "A - One.mp3")), entry(new File(["x"], "GX010001.MP4"))];
    let read = false;
    const folder = { isFile: false, isDirectory: true, name: "set", createReader: () => ({ readEntries: (ok: (e: unknown[]) => void) => ok(read ? [] : ((read = true), kids)) }) };
    fireEvent.drop(zone, { dataTransfer: { items: [{ webkitGetAsEntry: () => folder }], files: [] } });
    await waitFor(() => expect(a.addTrackFiles).toHaveBeenCalled());
    expect(a.addTrackFiles).toHaveBeenCalledWith("p1", ["/p/tracks/A - One.mp3"]);
    expect(a.uploadTrackFile).toHaveBeenCalledTimes(1);
  });

  it("in the desktop app, dropped files are found where they are (nothing copied); the drop hint shows only while dragging", async () => {
    a.addTrackFiles.mockResolvedValue({ id: "j" } as never);
    window.boothsync = { isApp: true, version: async () => "0.1.0", pick: vi.fn(), pathForFile: (f: File) => `/Users/me/Music/${f.name}`, notify: vi.fn() };
    try {
      render(<TracklistPanel project={project({ master_audio: { path: "/m.wav" } as never })} readOnly={false} onChanged={vi.fn()} />);
      const zone = screen.getByRole("region", { name: /Tracklist/ });
      const hint = "Drop the track files to place them in the set.";
      expect(screen.queryByText(hint)).toBeNull();
      fireEvent.dragOver(zone);
      expect(screen.getByText(hint)).toBeInTheDocument();
      fireEvent.drop(zone, { dataTransfer: { items: [], files: [new File(["x"], "A - One.mp3"), new File(["x"], "set folder")] } });
      await waitFor(() => expect(a.addTrackFiles).toHaveBeenCalledWith("p1", ["/Users/me/Music/A - One.mp3", "/Users/me/Music/set folder"]));
      expect(a.uploadTrackFile).not.toHaveBeenCalled();
      expect(screen.queryByText(hint)).toBeNull();
    } finally {
      delete window.boothsync;
    }
  });
});

describe("Tracklist: music sources and match confidence", () => {
  const withMaster = (over: Partial<Project> = {}) => project({ master_audio: { path: "/m.wav", duration_s: 2000 } as never, ...over });

  it("each placed track has a sure / unsure marker, and where it is heard shows on focus, rows staying one line", async () => {
    mu.tracks.mockResolvedValue({
      alignment: null,
      tracks: [
        { index: 0, name: "Fred again.. – Delilah", t: null, found_t: 5, found_end: 280, found_by: "file", score: 0.8, margin: 0.4, sure: "high", heard_spans: [[5, 280], [600, 640]], file: "/a.mp3", file_hint: null },
        { index: 1, name: "Disclosure – Latch", t: null, found_t: 300, found_end: 500, found_by: "waveform", score: 0.4, margin: 0.02, sure: "low", heard_spans: [[300, 500]], file: null, file_hint: null },
      ],
    });
    show(withMaster({ tracklist: list({ tracks: [
      { artist: "Fred again..", title: "Delilah", t: null, found_t: 5, found_by: "file", file: "/a.mp3" },
      { artist: "Disclosure", title: "Latch", t: null, found_t: 300, found_by: "waveform", waveform: [1] },
    ] }) }));
    await waitFor(() => expect(screen.getByText("sure")).toBeInTheDocument());
    const [first, second] = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(within(first).getByTitle("Sure where it plays")).toBeInTheDocument();
    expect(within(second).getByTitle("Not sure where it plays")).toBeInTheDocument();
    expect(first).toHaveAttribute("tabindex", "0");
    expect(first).toHaveAccessibleDescription("Heard 0:05–4:40, 10:00–10:40");
    expect(second).toHaveAccessibleDescription("Heard 5:00–8:20");
  });

  it("Find in my music folder waits for a folder, with the reason in its tip; Look up online shows only with a key", async () => {
    show(withMaster());
    await waitFor(() => expect(mu.settings).toHaveBeenCalled());
    await openAddFrom();
    const find = await screen.findByRole("menuitem", { name: /^Find in my music folder/ });
    expect(find).toBeDisabled();
    expect(find).toHaveAccessibleDescription("Set the folder in Settings first");
    expect(screen.queryByRole("menuitem", { name: "Look up online" })).toBeNull();
  });

  it("with a folder, starts the find and follows its job; a lookup refused without the tool says why", async () => {
    mu.settings.mockResolvedValue({ ...SETTINGS, library_folder: "/Users/me/Music", acoustid_key_set: true, lookup: { ready: true, key_set: true, fpcalc: true, detail: null } });
    mu.findInLibrary.mockResolvedValue({} as never);
    mu.lookup.mockRejectedValue(new ApiError(409, "lookup_unavailable", "Looking songs up needs Chromaprint's fpcalc. Install it (brew install chromaprint), then try again."));
    const p = withMaster();
    const { rerender } = render(
      <ToastProvider>
        <TracklistPanel project={p} readOnly={false} onChanged={vi.fn().mockResolvedValue(undefined)} />
      </ToastProvider>,
    );
    await waitFor(() => expect(mu.settings).toHaveBeenCalled());
    await act(async () => {});
    await addFrom("Find in my music folder");
    await waitFor(() => expect(mu.findInLibrary).toHaveBeenCalledWith("p1"));
    const job = { id: "j1", kind: "library" as const, project_id: "p1", target: null, status: "running" as const, progress: 0.4, message: "Reading Delilah.mp3 (3 of 9)", error: null };
    rerender(
      <ToastProvider>
        <TracklistPanel project={p} readOnly={false} onChanged={vi.fn().mockResolvedValue(undefined)} jobs={[job]} />
      </ToastProvider>,
    );
    expect(screen.getByText("Reading Delilah.mp3 (3 of 9) · 40%")).toBeInTheDocument();
    await addFrom("Look up online");
    expect(await screen.findByRole("alert")).toHaveTextContent("Looking songs up needs Chromaprint's fpcalc.");
  });

  it("a search that failed says why in plain words, never the engine's error", async () => {
    mu.settings.mockResolvedValue({ ...SETTINGS, library_folder: "/Users/me/Music" });
    const failed = { id: "j1", kind: "library" as const, project_id: "p1", target: null, status: "failed" as const, progress: 0.4, message: "", error: "KeyError: 'bpm'", error_code: null };
    render(
      <ToastProvider>
        <TracklistPanel project={withMaster()} readOnly={false} onChanged={vi.fn().mockResolvedValue(undefined)} jobs={[failed]} />
      </ToastProvider>,
    );
    const said = await screen.findByText(/^Couldn't search your music folder\. /);
    expect(said).not.toHaveTextContent("KeyError");
  });

  it("Import DJ history… takes a path, starts the job, and once done shows how sure the times are", async () => {
    mu.importHistory.mockResolvedValue({} as never);
    show(withMaster());
    await addFrom("Import DJ history…");
    fireEvent.change(screen.getByLabelText("DJ history file"), { target: { value: "'/Users/me/set.cue'" } });
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await waitFor(() => expect(mu.importHistory).toHaveBeenCalledWith("p1", { path: "/Users/me/set.cue" }));
    expect(screen.queryByLabelText("DJ history file")).toBeNull();
    await quiet();
  });

  it("Choose… opens the app's DJ-history picker (rekordbox, Serato, Traktor, CUE), not a plain file picker", async () => {
    mu.importHistory.mockResolvedValue({} as never);
    a.pick.mockResolvedValue({ paths: ["/Users/me/Music/rekordbox.xml"] });
    window.boothsync = { isApp: true, version: async () => "0.1.0", pick: vi.fn(), pathForFile: () => "", notify: vi.fn() };
    try {
      show(withMaster());
      await addFrom("Import DJ history…");
      fireEvent.click(screen.getByRole("button", { name: "Choose…" }));
      await waitFor(() => expect(mu.importHistory).toHaveBeenCalledWith("p1", { path: "/Users/me/Music/rekordbox.xml" }));
      expect(a.pick).toHaveBeenCalledWith("history");
    } finally {
      delete window.boothsync;
    }
  });

  it("an online lookup shows the name it found for each song, and Use this name names that song", async () => {
    mu.settings.mockResolvedValue({ ...SETTINGS, acoustid_key_set: true, lookup: { ready: true, key_set: true, fpcalc: true, detail: null } });
    mu.lookupState.mockResolvedValue({ available: { ready: true, key_set: true, fpcalc: true, detail: null }, results: [
      { song_id: "s2", start: 300, end: 500, found: { artist: "Disclosure", title: "Latch", score: 0.9, id: "r1" } },
      { song_id: "s3", start: 500, end: 700, found: null },
      { song_id: "s4", start: 700, end: 760.5, found: { artist: null, title: "Untitled Dub", score: 0.7, id: "r2" } },
    ] });
    a.patchOverrides.mockResolvedValue({} as never);
    a.getAnalysis.mockResolvedValue({ status: "ready", overrides: { names: [{ target: "song", t: 400, name: "Mine", orphaned: false }] } } as never);
    const changed = vi.fn().mockResolvedValue(undefined);
    let undo: () => Promise<boolean> = async () => false;
    const save = vi.fn(async (_label: string, apply: () => Promise<boolean>, revert: () => Promise<boolean>) => { undo = revert; return apply(); });
    render(<SettingStepsContext.Provider value={{ save, change: vi.fn() }}><TracklistPanel project={withMaster()} readOnly={false} onChanged={changed} /></SettingStepsContext.Provider>);
    const list = await screen.findByRole("list", { name: "Names found online" });
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["5:00Disclosure – LatchUse this name", "11:40Untitled DubUse this name"]);
    fireEvent.click(within(list).getByRole("button", { name: "Use this name: Disclosure – Latch" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "rename_song", t: 400, name: "Disclosure – Latch" }]));
    expect(await within(list).findByRole("button", { name: "Named Disclosure – Latch" })).toBeDisabled();
    expect(changed).toHaveBeenCalled();
    expect(within(list).getByRole("button", { name: "Use this name: Untitled Dub" })).toBeEnabled();
    // its undo puts back the name the user had given it
    await act(async () => void (await undo()));
    expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "rename_song", t: 400, name: "Mine" }]);
    expect(within(list).getByRole("button", { name: "Use this name: Disclosure – Latch" })).toBeEnabled();
  });

  it("a lookup that failed for some songs says how many and why, once", async () => {
    const looked = (over: object[]) => ({ available: { ready: true, key_set: true, fpcalc: true, detail: null }, results: over as never });
    const why = "Couldn't reach AcoustID. Check the connection and try again.";
    mu.settings.mockResolvedValue({ ...SETTINGS, acoustid_key_set: true, lookup: { ready: true, key_set: true, fpcalc: true, detail: null } });
    mu.lookupState.mockResolvedValue(looked([
      { song_id: "s2", start: 300, end: 500, found: { artist: null, title: "Night Bus Dub", score: 0.9, id: "r1" } },
      { song_id: "s3", start: 500, end: 700, found: null, error: why },
      { song_id: "s4", start: 700, end: 760, found: null, error: why },
    ]));
    const done = job("l", { kind: "lookup", target: null, status: "done", progress: 1 });
    render(
      <ToastProvider>
        <TracklistPanel project={withMaster()} readOnly={false} onChanged={vi.fn().mockResolvedValue(undefined)} jobs={[done]} />
      </ToastProvider>,
    );
    expect(await screen.findByText(`2 songs couldn't be looked up. ${why}`)).toBeInTheDocument();
    expect(screen.getByText("Names found for 1 of 3 songs")).toBeInTheDocument();
  });

  it("a list from a DJ history says where it came from and how sure its times are, in one line", async () => {
    show(withMaster({ tracklist: list({ alignment: { format: "rekordbox_xml", offset_s: 12, confidence: "medium", anchors: 2, spread_s: 3, timed: true } }) }));
    const line = screen.getByText("From rekordbox · times fairly sure");
    expect(line).toHaveAttribute("title", "2 tracks placed in the set agree, within 3 s.");
    await quiet();
  });
});
