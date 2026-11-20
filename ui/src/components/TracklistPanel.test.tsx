import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { Project, Tracklist } from "../api/types";
import { project } from "../test/fixtures";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return { ...actual, api: { setTracklist: vi.fn(), clearTracklist: vi.fn(), soundcloudStatus: vi.fn(), connectSoundcloud: vi.fn(), disconnectSoundcloud: vi.fn(), pick: vi.fn(), addTrackFiles: vi.fn(), uploadTrackFile: vi.fn(), getAnalysis: vi.fn() } };
});

import { api } from "../api/client";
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
  render(<TracklistPanel project={p} readOnly={false} onChanged={onChanged} />);
  return onChanged;
};

const OFF = { connected: false, key_help: "https://developers.soundcloud.com/docs/api/register-app" };
beforeEach(() => {
  vi.resetAllMocks();
  a.soundcloudStatus.mockResolvedValue(OFF);
});

const rows = () => screen.getAllByRole("listitem").map((li) => li.textContent);
const menuItem = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name: "Tracklist actions" }));
  fireEvent.click(await screen.findByRole("menuitem", { name }));
};

describe("Tracklist", () => {
  it("a track with no time of its own shows where the song map starts the song it named", async () => {
    a.getAnalysis.mockResolvedValue({ songs: [{ id: "s1", start: 5, end: 280, bpm: 128, name: "Fred again.. – Delilah" }, { id: "s2", start: 288, end: 600, bpm: 128, name: "Disclosure – Latch" }] } as never);
    show(project({ tracklist: list() }));
    await waitFor(() => expect(rows()).toEqual(["0:05Fred again.. – Delilah", "4:48Disclosure – Latch"]));
    expect(screen.getAllByRole("listitem")[1]).toHaveAttribute("title", "Where the song map starts this song");
    // not found by listening: the count stays the plain number
    expect(screen.getByRole("heading", { name: /Tracklist/ })).toHaveTextContent(/^Tracklist 2$/);
  });

  it("shows each SoundCloud track at the time it was found by its sound; one not found is muted", () => {
    show(project({ tracklist: list({ source: "https://soundcloud.com/x/sets/y", tracks: [
      { artist: "K.ONE", title: "TTML", t: null, waveform: [1, 2], found_t: 597 },
      { artist: "Empire Of The Sun", title: "Alive", t: null, waveform: [1, 2], found_t: null },
      { artist: null, title: "Track 3", t: null },
    ] }) }));
    expect(screen.getByRole("heading", { name: /Tracklist/ })).toHaveTextContent("Tracklist 1/3");
    expect(rows()).toEqual(["9:57K.ONE – TTML", "–Empire Of The Sun – Alive", "–Track 3"]);
    expect(screen.getAllByRole("listitem")[1]).toHaveClass("missing");
    expect(screen.getAllByRole("listitem")[1]).toHaveAttribute("title", "Not found in the set");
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
    a.clearTracklist.mockResolvedValue({ ok: true });
    show(project({ tracklist: list({ tracks: [{ artist: "A", title: "x", t: 0 }, { artist: "B", title: "y", t: 754 }] }) }));
    expect(screen.getByRole("heading", { name: /Tracklist/ })).toHaveTextContent("Tracklist 2");
    expect(screen.getByRole("heading", { name: /Tracklist/ })).not.toHaveTextContent("Optional");
    expect(rows()).toEqual(["0:00A – x", "12:34B – y"]);
    await menuItem("Edit…");
    expect(screen.getByLabelText("Tracks or link")).toHaveValue("0:00 A – x\n12:34 B – y");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await menuItem("Remove tracklist");
    await waitFor(() => expect(a.clearTracklist).toHaveBeenCalledWith("p1"));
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
    expect(screen.getByRole("link", { name: "Get an API key ›" })).toHaveAttribute("href", OFF.key_help);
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
    fireEvent.click(screen.getByRole("button", { name: "Add track files…" }));
    await waitFor(() => expect(a.pick).toHaveBeenCalledWith("tracks"));
    await waitFor(() => expect(a.addTrackFiles).toHaveBeenCalledWith("p1", ["/Users/me/Downloads/set"]));
    const job = { id: "j1", kind: "tracks", project_id: "p1", target: null, status: "running", progress: 0.4, message: "Finding TTML", error: null } as const;
    rerender(<TracklistPanel project={p} readOnly={false} onChanged={vi.fn()} jobs={[job]} />);
    expect(screen.getByRole("status")).toHaveTextContent("Finding TTML · 40%");
    expect(screen.getByRole("button", { name: "Finding…" })).toBeDisabled();
    // a list being found stays as it is: no Edit or Remove until the finding is done
    const finding = project({ master_audio: { path: "/m.wav" } as never, tracklist: list() });
    rerender(<TracklistPanel project={finding} readOnly={false} onChanged={vi.fn()} jobs={[job]} />);
    fireEvent.click(screen.getByRole("button", { name: "Tracklist actions" }));
    expect(await screen.findByRole("menuitem", { name: "Edit…" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "Remove tracklist" })).toBeDisabled();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    const done = project({ master_audio: { path: "/m.wav" } as never, tracklist: list({ tracks: [
      { artist: "K.ONE", title: "TTML", t: null, file: "/x/ttml.mp3", found_t: 664, found_by: "file" },
      { artist: "B", title: "y", t: null, file: "/x/y.mp3", found_t: 100, found_by: "file" },
    ] }) });
    rerender(<TracklistPanel project={done} readOnly={false} onChanged={vi.fn()} jobs={[{ ...job, status: "done", progress: 1 }]} />);
    expect(screen.getByRole("heading", { name: /Tracklist/ })).toHaveTextContent("Tracklist 2/2");
    expect(rows()).toEqual(["1:40B – y", "11:04K.ONE – TTML"]);
    expect(screen.getAllByRole("listitem")[1]).toHaveAttribute("title", "Placed by its file");
    fireEvent.click(screen.getByRole("button", { name: "Tracklist actions" }));
    expect(await screen.findByRole("menuitem", { name: "Add more track files…" })).toBeEnabled();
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
    window.multicut = { isApp: true, version: async () => "0.1.0", pick: vi.fn(), pathForFile: (f: File) => `/Users/me/Music/${f.name}`, notify: vi.fn() };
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
      delete window.multicut;
    }
  });
});
