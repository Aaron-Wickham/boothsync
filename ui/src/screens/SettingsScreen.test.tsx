import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return { ...actual, api: { getDefaults: vi.fn(), patchDefaults: vi.fn(), health: vi.fn(), soundcloudStatus: vi.fn(), connectSoundcloud: vi.fn(), disconnectSoundcloud: vi.fn() } };
});

import { api } from "../api/client";
import SettingsScreen, { motionChoice, shortPath } from "./SettingsScreen";

const a = vi.mocked(api);
const D = { energy: 1 as const, plan: "club" as const, effects: { motion: { on: true, intensity: 50 }, parts: [], kinds: {}, songs: [] } };

beforeEach(() => {
  vi.resetAllMocks();
  a.getDefaults.mockResolvedValue(D);
  a.health.mockResolvedValue({ ok: true, ffmpeg: "ffmpeg version 9.0.2 Copyright", ffprobe: "", gplog_lut: false, default_project_dir: "/Users/me/.setcut/projects", analysis: { ready: true, device: "mps", detail: "" } });
  a.soundcloudStatus.mockResolvedValue({ connected: false, key_help: "https://developers.soundcloud.com/docs/api/register-app" });
});

describe("Settings", () => {
  it("shows what new projects start from, SoundCloud, where projects live and the engine", async () => {
    render(<SettingsScreen />);
    const plan = await screen.findByRole("radiogroup", { name: "Shot plan" });
    expect(within(plan).getByRole("radio", { name: "Club" })).toBeChecked();
    expect(within(screen.getByRole("radiogroup", { name: "Energy" })).getByRole("radio", { name: "Normal" })).toBeChecked();
    expect(within(screen.getByRole("radiogroup", { name: "Motion" })).getByRole("radio", { name: "Medium" })).toBeChecked();
    expect(screen.getByText("Not connected")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Connect SoundCloud…" })).toBeInTheDocument();
    expect(screen.getByText("~/.setcut/projects")).toBeInTheDocument();
    // a long path gives way at its start (left ellipsis); the full path is the tooltip
    expect(screen.getByText("~/.setcut/projects").parentElement).toHaveClass("path-tail");
    expect(screen.getByText("~/.setcut/projects").parentElement).toHaveAttribute("title", expect.stringContaining("/Users/me/.setcut/projects"));
    expect(screen.getByText("Ready · Apple GPU")).toBeInTheDocument();
    expect(screen.getByText("ffmpeg 9.0.2")).toBeInTheDocument();
    expect(screen.queryByText(/Each keeps its analysis/)).toBeNull();
    expect(document.title).toBe("Settings · MultiCut");
  });

  it("saves a change at once and says so", async () => {
    a.patchDefaults.mockResolvedValue({ ...D, plan: "dj" });
    render(<SettingsScreen />);
    fireEvent.click(within(await screen.findByRole("radiogroup", { name: "Shot plan" })).getByRole("radio", { name: "DJ" }));
    await waitFor(() => expect(a.patchDefaults).toHaveBeenCalledWith({ plan: "dj" }));
    expect(await screen.findByText("✓ Saved")).toBeInTheDocument();
    const motion = screen.getByRole("radiogroup", { name: "Motion" });
    fireEvent.click(within(motion).getByRole("radio", { name: "Off" }));
    await waitFor(() => expect(a.patchDefaults).toHaveBeenLastCalledWith({ motion: { on: false, intensity: 50 } }));
    fireEvent.click(within(motion).getByRole("radio", { name: "High" }));
    await waitFor(() => expect(a.patchDefaults).toHaveBeenLastCalledWith({ motion: { on: true, intensity: 75 } }));
  });

  it("shows a saved Motion strength that is no preset as its own option", () => {
    expect(motionChoice({ on: true, intensity: 40 }).options.map((o) => o.label)).toEqual(["Off", "Low", "Custom", "Medium", "High"]);
    expect(motionChoice({ on: false, intensity: 40 }).value).toBe(0);
    expect(motionChoice({ on: true, intensity: 75 }).options).toHaveLength(4);
  });

  it("shortens the home folder", () => {
    expect(shortPath("/Users/me/.setcut/projects")).toBe("~/.setcut/projects");
    expect(shortPath("/Volumes/T7/projects")).toBe("/Volumes/T7/projects");
  });
});
