import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return { ...actual, aiApi: { get: vi.fn() }, getLooks: vi.fn(), subscribe: vi.fn(() => () => {}), api: { getMotion: vi.fn(), pick: vi.fn(), getDefaults: vi.fn(), patchDefaults: vi.fn(), health: vi.fn(), soundcloudStatus: vi.fn(), connectSoundcloud: vi.fn(), disconnectSoundcloud: vi.fn() }, music: { settings: vi.fn(), patchSettings: vi.fn(), forget: vi.fn(), learning: vi.fn() } };
});

import { aiApi, api, ApiError, getLooks, music, subscribe } from "../api/client";
import type { EffectSettings, EngineEvent, MotionPreset, MusicSettingsView, ProjectDefaults } from "../api/types";
import { EngineProvider } from "../lib/engine";
import { LOOKS } from "../lib/looks";
import { resetLooks } from "../lib/useLooks";
import { resetMotionCatalogue } from "../lib/useMotionCatalogue";
import engine from "../test/motionEngine.json";
import { quiet } from "../test/quiet";
import { SLOW_MS } from "../ui/SlowNote";
import SettingsScreen, { shortPath } from "./SettingsScreen";

const PRESETS = engine.catalogue.presets as unknown as MotionPreset[];
const a = vi.mocked(api);
const m = vi.mocked(music);
const LEARNING = { enabled: true, answers: 0, positives: 0, projects: 0, trained_at: null, trained_on: 0, needed: 20, in_use: false, updating: false, share: 0 };
const MUSIC: MusicSettingsView = {
  learn_from_answers: true, library_folder: null, acoustid_key_set: false, learning: LEARNING,
  library: { folder: null, indexed: 0, failed: 0 }, lookup: { ready: false, key_set: false, fpcalc: true, detail: "Enter your AcoustID key in Settings to look songs up online." },
};
const D: ProjectDefaults & { effects: EffectSettings } = { energy: 1, plan: "club", hero_drops: true, strobe: false, pace_from_energy: true, role_rules: true, effects: { motion: { on: true, intensity: 50 }, parts: [], kinds: {}, songs: [] } };

beforeEach(() => {
  vi.resetAllMocks();
  resetMotionCatalogue();
  resetLooks();
  vi.mocked(getLooks).mockResolvedValue({ looks: LOOKS });
  vi.mocked(subscribe).mockReturnValue(() => {});
  a.getMotion.mockResolvedValue({ fields: [], presets: PRESETS });
  a.getDefaults.mockResolvedValue(D);
  a.health.mockResolvedValue({ ok: true, ffmpeg: "ffmpeg version 9.0.2 Copyright", ffprobe: "", gplog_lut: false, default_project_dir: "/Users/me/.boothsync/projects", analysis: { ready: true, device: "mps", detail: "" } });
  a.soundcloudStatus.mockResolvedValue({ connected: false, key_help: "https://developers.soundcloud.com/docs/api/register-app" });
  m.settings.mockResolvedValue(MUSIC);
  vi.mocked(aiApi.get).mockResolvedValue({ on: false, key: null, apps: [], used_at: null });
});

describe("Settings", () => {
  it("says so when loading takes long, and stops once it has loaded", async () => {
    vi.useFakeTimers();
    try {
      let answer!: (d: typeof D) => void;
      a.getDefaults.mockReturnValue(new Promise((r) => (answer = r)));
      render(<SettingsScreen />);
      await act(async () => vi.advanceTimersByTime(SLOW_MS));
      expect(screen.getByText("Still loading. Your Mac is busy.")).toBeInTheDocument();
      await act(async () => answer(D));
      expect(screen.queryByText("Still loading. Your Mac is busy.")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a folder for every project's exports, and back to each project's own", async () => {
    a.getDefaults.mockResolvedValue({ ...D, export_folder: null });
    a.pick.mockResolvedValue({ paths: ["/Users/me/Movies/Sets"] });
    a.patchDefaults.mockResolvedValue({ ...D, export_folder: "/Users/me/Movies/Sets" });
    render(<SettingsScreen />);
    expect(await screen.findByText("Each project's own folder")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Change the exports folder" }));
    await waitFor(() => expect(a.patchDefaults).toHaveBeenCalledWith({ export_folder: "/Users/me/Movies/Sets" }));
    expect(await screen.findByText("~/Movies/Sets")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Reset" })[0]);
    await waitFor(() => expect(a.patchDefaults).toHaveBeenLastCalledWith({ export_folder: null }));
  });

  it("two quick changes: the first one's answer coming last doesn't put the old value back", async () => {
    render(<SettingsScreen />);
    const looks = await screen.findByRole("radiogroup", { name: "Look" });
    const answers: ((d: typeof D) => void)[] = [];
    a.patchDefaults.mockImplementation(() => new Promise((r) => answers.push(r as never)));
    fireEvent.click(within(looks).getByRole("radio", { name: /^Hype/ }));
    fireEvent.click(within(looks).getByRole("radio", { name: /^DJ focus/ }));
    const [first, second] = a.patchDefaults.mock.calls.map((c) => c[0].look!);
    await act(async () => answers[1]({ ...D, ...second }));
    await act(async () => answers[0]({ ...D, ...first }));
    expect(within(looks).getByRole("radio", { name: /^DJ focus/ })).toBeChecked();
  });

  it("rekordbox phrases are off until turned on, and can't be without rekordbox", async () => {
    m.settings.mockResolvedValue({ ...MUSIC, rekordbox_phrases: false, rekordbox_found: true });
    m.patchSettings.mockResolvedValue({ ...MUSIC, rekordbox_phrases: true, rekordbox_found: true });
    const { unmount } = render(<SettingsScreen />);
    const sw = await screen.findByRole("switch", { name: "Use my rekordbox phrases" });
    expect(sw).not.toBeChecked();
    fireEvent.click(sw);
    await waitFor(() => expect(m.patchSettings).toHaveBeenCalledWith({ rekordbox_phrases: true }));
    await waitFor(() => expect(screen.getByRole("switch", { name: "Use my rekordbox phrases" })).toBeChecked());
    unmount();
    m.settings.mockResolvedValue({ ...MUSIC, rekordbox_phrases: false, rekordbox_found: false });
    render(<SettingsScreen />);
    expect(await screen.findByRole("switch", { name: "Use my rekordbox phrases" })).toBeDisabled();
    expect(screen.getByText("rekordbox isn't on this Mac")).toBeInTheDocument();
  });

  it("shows what new projects start from, SoundCloud, and where projects live", async () => {
    render(<SettingsScreen />);
    const looks = await screen.findByRole("radiogroup", { name: "Look" });
    expect(within(looks).getAllByRole("radio").map((r) => r.textContent)).toEqual(["SmoothLong shots, gentle", "ClubFaster on drops", "HypeFast, flips into drops", "DJ focusMostly on the DJ"]);
    expect(within(looks).getByRole("radio", { name: /^Club/ })).toBeChecked();
    expect(screen.queryByText("Shot plan")).toBeNull(); // the Look says both
    expect(within(await screen.findByRole("radiogroup", { name: "Motion" })).getByRole("radio", { name: "Subtle" })).toBeChecked();
    expect(screen.getByText("Not connected")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Connect SoundCloud…" })).toBeInTheDocument();
    expect(screen.getByText("~/.boothsync/projects")).toBeInTheDocument();
    // a long path gives way at its start (left ellipsis); the full path is the tooltip
    expect(screen.getByText("~/.boothsync/projects").parentElement).toHaveClass("path-tail");
    expect(screen.getByText("~/.boothsync/projects").parentElement).toHaveAttribute("title", expect.stringContaining("/Users/me/.boothsync/projects"));
    expect(screen.getByText("Ready")).toBeInTheDocument();
    expect(screen.queryByText(/ffmpeg/)).toBeNull();
    expect(document.title).toBe("Settings · BoothSync");
  });

  it("every row is there from the start, and says so when it can't be read", async () => {
    a.getDefaults.mockRejectedValue(new Error("down"));
    a.getMotion.mockRejectedValue(new Error("down"));
    render(<SettingsScreen />);
    for (const name of ["Look", "Motion"]) expect(screen.getByText(name)).toBeInTheDocument(); // before anything answers
    expect((await screen.findAllByText("Not known yet")).length).toBeGreaterThan(0);
  });

  it("a check that fails says so on its row, with Try again (never a blank row)", async () => {
    a.health.mockRejectedValueOnce(new Error("down"));
    a.soundcloudStatus.mockRejectedValueOnce(new Error("down"));
    render(<SettingsScreen />);
    const engine = within(await screen.findByRole("region", { name: "About" }));
    expect(await engine.findByText("Couldn't reach the music analysis")).toBeInTheDocument();
    const sc = within(screen.getByRole("region", { name: "SoundCloud" }));
    expect(sc.getByText("Couldn't reach SoundCloud")).toBeInTheDocument();
    fireEvent.click(engine.getByRole("button", { name: "Try again" }));
    expect(await engine.findByText("Ready")).toBeInTheDocument();
    expect(engine.queryByRole("button", { name: "Try again" })).toBeNull();
    fireEvent.click(sc.getByRole("button", { name: "Try again" }));
    expect(await sc.findByText("Not connected")).toBeInTheDocument();
    expect(a.health).toHaveBeenCalledTimes(2);
    expect(a.soundcloudStatus).toHaveBeenCalledTimes(2);
  });

  it("saves a change at once and says so", async () => {
    a.patchDefaults.mockResolvedValue({ ...D, ...LOOKS[2].settings });
    render(<SettingsScreen />);
    fireEvent.click(within(await screen.findByRole("radiogroup", { name: "Look" })).getByRole("radio", { name: /^Hype/ }));
    // all six settings, so nothing of the Look before it stays
    await waitFor(() => expect(a.patchDefaults).toHaveBeenCalledWith({ look: { energy: 2, plan: "crowd", hero_drops: true, strobe: true, pace_from_energy: true, role_rules: true } }));
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    const motion = await screen.findByRole("radiogroup", { name: "Motion" });
    expect(within(motion).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Still", "Subtle", "Cinematic", "Club", "Bounce", "Hype", "Handheld", "Strobe"]);
    fireEvent.click(within(motion).getByRole("radio", { name: "Hype" }));
    await waitFor(() => expect(a.patchDefaults).toHaveBeenLastCalledWith({ motion: PRESETS.find((p) => p.id === "hype")!.setting }));
  });

  it("numbers that are no preset light no tile and say Custom", async () => {
    a.getDefaults.mockResolvedValue({ ...D, effects: { ...D.effects, motion: { on: true, intensity: 50, params: { zoom_pct: 7 } } } });
    render(<SettingsScreen />);
    const motion = await screen.findByRole("radiogroup", { name: "Motion" });
    expect(within(motion).queryByRole("radio", { checked: true })).toBeNull();
    expect(screen.getByText("Now: Custom")).toBeInTheDocument();
  });

  it("a Look lights as it is pressed, and the one that is stored lights again when it can't be saved", async () => {
    let no!: (e: unknown) => void;
    a.patchDefaults.mockReturnValue(new Promise((_, reject) => (no = reject)));
    render(<SettingsScreen />);
    const looks = within(await screen.findByRole("radiogroup", { name: "Look" }));
    fireEvent.click(looks.getByRole("radio", { name: /^Smooth/ }));
    expect(looks.getByRole("radio", { name: /^Smooth/ })).toBeChecked();
    await act(async () => no(new Error("full")));
    expect(looks.getByRole("radio", { name: /^Club/ })).toBeChecked();
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("the user's own Looks come after the app's; settings that are no Look light none and say Custom", async () => {
    const own = { id: "user-1", name: "Late night", builtin: false, settings: { ...LOOKS[1].settings, plan: "even" as const } };
    vi.mocked(getLooks).mockResolvedValue({ looks: [...LOOKS, own] });
    a.getDefaults.mockResolvedValue({ ...D, plan: "even" });
    const { unmount } = render(<SettingsScreen />);
    const tile = await screen.findByRole("radio", { name: /^Late night/ });
    expect(tile).toBeChecked();
    expect(tile).toHaveTextContent("Your own");
    unmount();
    a.getDefaults.mockResolvedValue({ ...D, strobe: true });
    render(<SettingsScreen />);
    const looks = await screen.findByRole("radiogroup", { name: "Look" });
    expect(within(looks).queryByRole("radio", { checked: true })).toBeNull();
    expect(looks).toHaveAccessibleDescription("Now: Custom");
  });

  it("only the user's own Looks couldn't be read: they come when the engine is back", async () => {
    let emit: (e: EngineEvent) => void = () => {};
    vi.mocked(subscribe).mockImplementation((cb) => {
      emit = cb;
      return () => {};
    });
    vi.mocked(getLooks).mockRejectedValueOnce(new ApiError(0, "network", ""));
    render(<EngineProvider><SettingsScreen /></EngineProvider>);
    expect(await screen.findByRole("radio", { name: /^DJ focus/ })).toBeInTheDocument();
    // the tiles can be drawn before the Looks are asked for: only once that has failed is there something to ask again
    await waitFor(() => expect(getLooks).toHaveBeenCalledTimes(1));
    await quiet();
    vi.mocked(getLooks).mockResolvedValue({ looks: [...LOOKS, { id: "user-1", name: "Late night", builtin: false, settings: { ...LOOKS[1].settings, plan: "even" } }] });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    act(() => emit({ type: "disconnected" }));
    act(() => vi.advanceTimersByTime(3000));
    vi.useRealTimers();
    expect(screen.queryByRole("radio", { name: /^Late night/ })).toBeNull();
    act(() => emit({ type: "reconnected" }));
    expect(await screen.findByRole("radio", { name: /^Late night/ })).toBeInTheDocument();
  });

  it("the engine is back: what couldn't be read is read then, the user's own Looks too", async () => {
    let emit: (e: EngineEvent) => void = () => {};
    vi.mocked(subscribe).mockImplementation((cb) => {
      emit = cb;
      return () => {};
    });
    const down = new ApiError(0, "network", "");
    a.getDefaults.mockRejectedValue(down);
    a.health.mockRejectedValue(down);
    a.soundcloudStatus.mockRejectedValue(down);
    vi.mocked(getLooks).mockRejectedValue(down);
    render(<EngineProvider><SettingsScreen /></EngineProvider>);
    expect((await screen.findAllByText("Not known yet")).length).toBeGreaterThan(0);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    act(() => emit({ type: "disconnected" }));
    act(() => vi.advanceTimersByTime(3000));
    vi.useRealTimers();
    a.getDefaults.mockResolvedValue(D);
    a.health.mockResolvedValue({ ok: true, ffmpeg: "ffmpeg version 9.0.2 Copyright", ffprobe: "", gplog_lut: false, default_project_dir: "/Users/me/.boothsync/projects", analysis: { ready: true, device: "mps", detail: "" } });
    a.soundcloudStatus.mockResolvedValue({ connected: false, key_help: "" });
    vi.mocked(getLooks).mockResolvedValue({ looks: [...LOOKS, { id: "user-1", name: "Late night", builtin: false, settings: { ...LOOKS[1].settings, plan: "even" } }] });
    act(() => emit({ type: "reconnected" }));
    expect(await screen.findByRole("radio", { name: /^Late night/ })).toBeInTheDocument();
    expect(within(screen.getByRole("radiogroup", { name: "Look" })).getByRole("radio", { name: /^Club/ })).toBeChecked();
    expect(await screen.findByText("Not connected")).toBeInTheDocument();
    expect(await screen.findByText("Ready")).toBeInTheDocument();
    expect(screen.queryByText("Not known yet")).toBeNull();
  });

  it("says when the presets can't be read, and tries again", async () => {
    a.getMotion.mockRejectedValueOnce(new Error("gone"));
    render(<SettingsScreen />);
    expect(await screen.findByText("Couldn't reach the Motion presets")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("radiogroup", { name: "Motion" })).toBeInTheDocument();
  });

  it("shortens the home folder", () => {
    expect(shortPath("/Users/me/.boothsync/projects")).toBe("~/.boothsync/projects");
    expect(shortPath("/Volumes/T7/projects")).toBe("/Volumes/T7/projects");
  });
});

describe("Settings › Music", () => {
  const music_ = () => within(screen.getByRole("region", { name: "Music" }));

  it("the music folder can be taken away again", async () => {
    m.settings.mockResolvedValue({ ...MUSIC, library_folder: "/Users/me/Music", library: { folder: "/Users/me/Music", indexed: 120, failed: 0 } });
    m.patchSettings.mockResolvedValue(MUSIC);
    render(<SettingsScreen />);
    await screen.findByText("~/Music");
    fireEvent.click(music_().getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(m.patchSettings).toHaveBeenCalledWith({ library_folder: null }));
    await waitFor(() => expect(music_().queryByText("~/Music")).toBeNull());
  });

  it("sets the music folder from a typed path (no app picker in a browser)", async () => {
    m.patchSettings.mockResolvedValue({ ...MUSIC, library_folder: "/Users/me/Music", library: { folder: "/Users/me/Music", indexed: 120, failed: 0 } });
    render(<SettingsScreen />);
    // none yet: the field is there at once
    fireEvent.change(await screen.findByLabelText("Music folder"), { target: { value: "'/Users/me/Music'" } });
    fireEvent.click(music_().getByRole("button", { name: "Use" }));
    await waitFor(() => expect(m.patchSettings).toHaveBeenCalledWith({ library_folder: "/Users/me/Music" }));
    expect(await music_().findByText("~/Music")).toBeInTheDocument();
    expect(music_().getByRole("button", { name: "Change…" })).toBeInTheDocument();
  });

  it("learning: a switch, how many answers it is based on, and Forget", async () => {
    m.settings.mockResolvedValue({ ...MUSIC, learning: { ...LEARNING, answers: 34, in_use: true } });
    m.patchSettings.mockResolvedValue({ ...MUSIC, learn_from_answers: false, learning: { ...LEARNING, answers: 34, enabled: false } });
    m.forget.mockResolvedValue({ ...LEARNING });
    render(<SettingsScreen />);
    const sw = await screen.findByRole("switch", { name: "Learn from my answers" });
    expect(sw).toHaveAttribute("aria-checked", "true");
    expect(music_().getByText("Based on 34 answers · in use")).toBeInTheDocument();
    fireEvent.click(sw);
    await waitFor(() => expect(m.patchSettings).toHaveBeenCalledWith({ learn_from_answers: false }));
    // it can't be undone, so it asks first; Cancel keeps them
    fireEvent.click(music_().getByRole("button", { name: "Forget" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
    expect(m.forget).not.toHaveBeenCalled();
    fireEvent.click(music_().getByRole("button", { name: "Forget" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Forget" }));
    await waitFor(() => expect(music_().getByText("No answers yet")).toBeInTheDocument());
    expect(m.forget).toHaveBeenCalled();
  });

  it("learning: counts the answers before it is in use, and looks again while it learns in the background", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      m.settings.mockResolvedValue({ ...MUSIC, learning: { ...LEARNING, answers: 26, updating: true } });
      m.learning.mockResolvedValue({ ...LEARNING, answers: 26, trained_on: 26, in_use: true });
      render(<SettingsScreen />);
      expect(await music_().findByText("Based on 26 answers · learning…")).toBeInTheDocument();
      expect(music_().getByRole("button", { name: "Forget" })).toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(await music_().findByText("Based on 26 answers · in use")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("learning: fewer answers than it needs says how many", async () => {
    m.settings.mockResolvedValue({ ...MUSIC, learning: { ...LEARNING, answers: 7 } });
    render(<SettingsScreen />);
    expect(await music_().findByText("Based on 7 answers · needs 20")).toBeInTheDocument();
  });

  it("online lookup is off until a key is entered; one plain line says what it does; the setup command waits behind How to set this up", async () => {
    m.settings.mockResolvedValue({ ...MUSIC, lookup: { ...MUSIC.lookup, fpcalc: false } });
    m.patchSettings.mockResolvedValue({ ...MUSIC, acoustid_key_set: true, lookup: { ready: false, key_set: true, fpcalc: false, detail: "Looking songs up needs Chromaprint's fpcalc." } });
    render(<SettingsScreen />);
    const field = await music_().findByLabelText("Song lookup key");
    expect(music_().getByText("Finds song names online, with a free key from acoustid.org. Your music never leaves this Mac.")).toBeInTheDocument();
    expect(music_().getByRole("button", { name: "How to set this up" })).toHaveAttribute("aria-expanded", "false");
    expect(music_().getByText(/brew install/)).not.toBeVisible();
    expect(music_().getByRole("button", { name: "Turn on" })).toBeDisabled();
    fireEvent.change(field, { target: { value: " abc123 " } });
    fireEvent.click(music_().getByRole("button", { name: "Turn on" }));
    await waitFor(() => expect(m.patchSettings).toHaveBeenCalledWith({ acoustid_key: "abc123" }));
    expect(await music_().findByText("Not ready yet")).toBeInTheDocument();
    expect(music_().getByRole("button", { name: "Remove key" })).toBeInTheDocument();
  });
});
