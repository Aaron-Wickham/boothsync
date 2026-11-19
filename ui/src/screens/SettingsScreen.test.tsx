import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return { ...actual, api: { getDefaults: vi.fn(), patchDefaults: vi.fn(), health: vi.fn(), soundcloudStatus: vi.fn(), connectSoundcloud: vi.fn(), disconnectSoundcloud: vi.fn() } };
});

import { api } from "../api/client";
import SettingsScreen from "./SettingsScreen";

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
    expect(screen.getByRole("switch", { name: "Motion" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Connect SoundCloud…" })).toBeInTheDocument();
    expect(screen.getByText("/Users/me/.setcut/projects")).toBeInTheDocument();
    expect(screen.getByText("Ready (Apple GPU)")).toBeInTheDocument();
    expect(document.title).toBe("Settings · MultiCut");
  });

  it("saves a change at once and says so", async () => {
    a.patchDefaults.mockResolvedValue({ ...D, plan: "dj" });
    render(<SettingsScreen />);
    fireEvent.click(within(await screen.findByRole("radiogroup", { name: "Shot plan" })).getByRole("radio", { name: "DJ" }));
    await waitFor(() => expect(a.patchDefaults).toHaveBeenCalledWith({ plan: "dj" }));
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("switch", { name: "Motion" }));
    await waitFor(() => expect(a.patchDefaults).toHaveBeenLastCalledWith({ motion: { on: false, intensity: 50 } }));
  });
});
