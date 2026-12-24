import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, RoomSound } from "../api/types";
import { cam, media, project, rec, sync } from "../test/fixtures";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return { ...actual, api: { ...actual.api, waveform: vi.fn(), patchRoom: vi.fn(), deleteRoom: vi.fn(), addSounds: vi.fn(), setSoundKind: vi.fn(), pick: vi.fn() } };
});

import { api } from "../api/client";
import RoomCard from "./RoomCard";
import SoundKind from "./SoundKind";

const a = vi.mocked(api);
const changed = vi.fn(() => Promise.resolve());
const wav = { ...media("/s/ZOOM0001.WAV"), width: 0, height: 0, fps: null, video_codec: null, bit_depth: 32, audio_float: true, audio_channels: 4 };
const zoom = (over: Partial<RoomSound> = {}, r = {}): RoomSound =>
  ({ id: "h5", label: "H5 crowd", channels: [{ first: 0, count: 2, label: "Mics 1–2" }, { first: 2, count: 2, label: "Mics 3–4" }], recordings: [rec("z1", { files: ["/s/ZOOM0001.WAV"], media: [wav], duration_s: 600, proxy_path: "/p/z1.flac", ...r })], ...over }) as RoomSound;
const withRoom = (room: RoomSound, over: Partial<Project> = {}) => project({ cameras: [cam("Cam 1", [rec("r1")])], room_sounds: [room], sync: { r1: sync("ok"), z1: sync("ok") }, ...over });
const show = (room = zoom(), over: Partial<Project> = {}) => {
  render(<RoomCard project={withRoom(room, over)} room={room} jobs={[]} jobEta={{}} readOnly={false} onChanged={changed} upsertJob={() => {}} />);
  return within(screen.getByRole("region", { name: "H5 crowd" }));
};

beforeEach(() => {
  vi.clearAllMocks();
  a.waveform.mockResolvedValue({ peaks: [-0.2, 0.2, -1, 1] } as never);
  a.patchRoom.mockResolvedValue(zoom());
  a.setSoundKind.mockResolvedValue(project());
});

describe("a room sound on Import", () => {
  it("says its name, length and one status, with the shape of its sound; file facts wait in Details", async () => {
    const c = show();
    expect(c.getByRole("heading", { name: "H5 crowd" })).toBeInTheDocument();
    expect(c.getByText("10:00")).toBeInTheDocument();
    expect(c.getByText("Ready")).toBeInTheDocument();
    await waitFor(() => expect(document.querySelectorAll(".room-wave rect")).toHaveLength(2));
    expect(c.queryByText("Bit depth")).toBeNull();
    await userEvent.click(c.getByRole("button", { name: "Details for H5 crowd" }));
    expect(c.getByText("4 channels")).toBeInTheDocument();
    expect(c.getByText("48 kHz")).toBeInTheDocument();
    expect(c.getByText("32-bit float")).toBeInTheDocument();
  });

  it("picks which mics to use, and puts the choice back when it can't be saved", async () => {
    const c = show();
    const mics = within(c.getByRole("radiogroup", { name: "Channels of H5 crowd" }));
    expect(mics.getByRole("radio", { name: "Mics 1–2" })).toBeChecked();
    await userEvent.click(mics.getByRole("radio", { name: "Mics 3–4" }));
    expect(a.patchRoom).toHaveBeenCalledWith("p1", "h5", { audio_pair: 2 });
    await waitFor(() => expect(changed).toHaveBeenCalled());
    a.patchRoom.mockRejectedValueOnce(new Error("409"));
    await userEvent.click(mics.getByRole("radio", { name: "Mics 1–2" }));
    expect(await c.findByRole("alert")).toBeInTheDocument();
  });

  it("two channels or fewer: nothing to choose", () => {
    expect(show(zoom({ channels: [] })).queryByRole("radiogroup", { name: /Channels/ })).toBeNull();
  });

  it("a missing file says so in its status", () => {
    const c = show(zoom({}, { offline: true, proxy_path: null }));
    expect(c.getByText("File missing")).toHaveClass("cam-status");
    expect(c.getByText("Offline. Connect the drive with /s.")).toBeInTheDocument();
  });

  it("is renamed in place", async () => {
    const c = show();
    await userEvent.click(c.getByRole("button", { name: "Rename H5 crowd" }));
    const input = c.getByRole("textbox", { name: "Room sound name" });
    await userEvent.clear(input);
    await userEvent.type(input, "Back of the room{Enter}");
    expect(a.patchRoom).toHaveBeenCalledWith("p1", "h5", { label: "Back of the room" });
  });
});

describe("Music or room sound", () => {
  it("both choices are in view; a change that clears start times is asked first", async () => {
    show();
    const kind = within(screen.getByRole("radiogroup", { name: "What H5 crowd is" }));
    expect(kind.getByRole("radio", { name: "Room sound" })).toBeChecked();
    await userEvent.click(kind.getByRole("radio", { name: "Music" }));
    expect(a.setSoundKind).not.toHaveBeenCalled();
    const ask = within(screen.getByRole("dialog", { name: "Use H5 crowd as the music?" }));
    expect(ask.getByText(/master\.wav becomes a room sound/)).toBeInTheDocument();
    await userEvent.click(ask.getByRole("button", { name: "Use as the music" }));
    expect(a.setSoundKind).toHaveBeenCalledWith("p1", "h5", "music");
  });

  it("with nothing to lose it changes at once", async () => {
    const p = project({ cameras: [], sync: {} });
    render(<SoundKind project={p} id="music" name="ZOOM0001.WAV" disabled={false} onChanged={changed} />);
    await userEvent.click(screen.getByRole("radio", { name: "Room sound" }));
    expect(a.setSoundKind).toHaveBeenCalledWith("p1", "music", "room");
  });

  it("a recording in several parts can't be the music", () => {
    show(zoom({}, { files: ["/s/a.wav", "/s/b.wav"], media: [wav, wav] }));
    expect(screen.getByRole("radio", { name: "Music" })).toBeDisabled();
  });
});
