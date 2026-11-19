import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { Project, Tracklist } from "../api/types";
import { project } from "../test/fixtures";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return { ...actual, api: { setTracklist: vi.fn(), clearTracklist: vi.fn(), soundcloudStatus: vi.fn(), connectSoundcloud: vi.fn(), disconnectSoundcloud: vi.fn() } };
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

describe("Tracklist", () => {
  it("says where each SoundCloud track was found by its sound", () => {
    show(project({ tracklist: list({ source: "https://soundcloud.com/x/sets/y", tracks: [
      { artist: "K.ONE", title: "TTML", t: null, waveform: [1, 2], found_t: 597 },
      { artist: "Empire Of The Sun", title: "Alive", t: null, waveform: [1, 2], found_t: null },
      { artist: null, title: "Track 3", t: null },
    ] }) }));
    expect(screen.getByText(/Found 1 of 3 in the set by their sound/)).toBeInTheDocument();
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "K.ONE – TTML · plays at 9:57", "Empire Of The Sun – Alive · not found by sound", "Track 3",
    ]);
  });

  it("is optional: says what it does, and sends what was pasted", async () => {
    a.setTracklist.mockResolvedValue(list());
    const changed = show(project());
    expect(screen.getByRole("heading", { name: /Tracklist/ })).toHaveTextContent("Optional");
    expect(screen.getByText(/splits the set into exactly that many songs and names every chapter/)).toBeInTheDocument();
    const use = screen.getByRole("button", { name: "Use this tracklist" });
    expect(use).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Tracks or link"), { target: { value: "Fred again.. - Delilah\nDisclosure - Latch" } });
    fireEvent.click(use);
    await waitFor(() => expect(a.setTracklist).toHaveBeenCalledWith("p1", { text: "Fred again.. - Delilah\nDisclosure - Latch" }));
    await waitFor(() => expect(changed).toHaveBeenCalled());
  });

  it("shows the saved list in order; Edit puts it back as text with the times; Remove clears it", async () => {
    a.clearTracklist.mockResolvedValue({ ok: true });
    show(project({ tracklist: list({ tracks: [{ artist: "A", title: "x", t: 0 }, { artist: "B", title: "y", t: 754 }] }) }));
    expect(screen.getByText("2 tracks")).toBeInTheDocument();
    expect(screen.getByText(/pasted · with start times/)).toBeInTheDocument();
    expect(screen.getByText(/Each song starts at its track's time/)).toBeInTheDocument();
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["0:00 A – x", "12:34 B – y"]);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByLabelText("Tracks or link")).toHaveValue("0:00 A – x\n12:34 B – y");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(a.clearTracklist).toHaveBeenCalledWith("p1"));
  });

  it("says when SoundCloud left names out, and shows the engine's reason when a list is refused", async () => {
    show(project({ tracklist: list({ source: "https://soundcloud.com/x/sets/y", complete: false }) }));
    expect(screen.getByText(/from SoundCloud/)).toBeInTheDocument();
    expect(await screen.findByText(/public page shares only the first few tracks/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    a.setTracklist.mockRejectedValue(new ApiError(400, "invalid_tracklist", "Couldn't reach SoundCloud. Check the connection, or paste the list instead."));
    fireEvent.click(screen.getByRole("button", { name: "Use this tracklist" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't reach SoundCloud");
  });

  it("connects SoundCloud with the user's key, then offers to read the playlist again; Disconnect forgets it", async () => {
    a.connectSoundcloud.mockResolvedValue({ ...OFF, connected: true });
    a.disconnectSoundcloud.mockResolvedValue(OFF);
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
    expect(await screen.findByText("SoundCloud connected")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Read the playlist again" }));
    await waitFor(() => expect(a.setTracklist).toHaveBeenCalledWith("p1", { url: link }));
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(a.disconnectSoundcloud).toHaveBeenCalled());
  });
});
