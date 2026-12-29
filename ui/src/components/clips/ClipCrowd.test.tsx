import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Clip, ClipCrowd } from "../../api/types";
import type { AuditionPlayer } from "../../lib/audition";
import type { ClipsHook } from "../../lib/useClips";
import { cam, media, rec } from "../../test/fixtures";
import { ClipCrowdSection } from "./ClipCrowd";

const CLIP = { id: "k1", name: "Drop 2", start: 100, end: 130 } as Clip;
const CAMS = [
  cam("GOPRO 1", [rec("r1")], "c1"),
  cam("GOPRO 2", [rec("r2")], "c2"),
  cam("Phone", [rec("r3", { media: [{ ...media("/v/r3.mp4"), has_audio: false }] })], "c3"),
];
const fakePlayer = () => ({ prime: vi.fn(), start: vi.fn<AuditionPlayer["start"]>().mockResolvedValue(undefined), stop: vi.fn(), position: () => null, header: () => null, onEnded: vi.fn(), dispose: vi.fn() });

let crowd: ClipCrowd;
let setCrowd: ReturnType<typeof vi.fn>;
let player: ReturnType<typeof fakePlayer>;
const mount = () =>
  render(<ClipCrowdSection projectId="p1" clip={CLIP} cameras={CAMS} hook={{ crowd, setCrowd } as unknown as ClipsHook} roomCameraId="c2" off={false} player={player} />);

beforeEach(() => {
  crowd = { camera_id: null, level: "off", custom_db: -15 };
  setCrowd = vi.fn().mockResolvedValue(true);
  player = fakePlayer();
});

describe("Clip panel: crowd sound", () => {
  it("starts Off on the full set's room camera; Hear the crowd waits for a level", () => {
    mount();
    expect(within(screen.getByRole("radiogroup", { name: "Crowd camera" })).getByRole("radio", { name: "GOPRO 2" })).toHaveAttribute("aria-checked", "true");
    expect(within(screen.getByRole("radiogroup", { name: "Crowd sound" })).getByRole("radio", { name: "Off" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("button", { name: "Hear the crowd" })).toBeDisabled();
  });

  it("a level and a camera go to the clips hook; a camera without sound can't be picked", () => {
    mount();
    fireEvent.click(screen.getByRole("radio", { name: "Low" }));
    expect(setCrowd).toHaveBeenCalledWith({ level: "low" });
    const cams = within(screen.getByRole("radiogroup", { name: "Crowd camera" }));
    expect(cams.getByRole("radio", { name: "Phone" })).toBeDisabled();
    fireEvent.click(cams.getByRole("radio", { name: "GOPRO 1" }));
    expect(setCrowd).toHaveBeenCalledWith({ camera_id: "c1" });
  });

  it("Hear the crowd plays this clip's mix from the engine", async () => {
    crowd = { camera_id: "c1", level: "high", custom_db: -15 };
    mount();
    expect(screen.getByText("6 dB under the music.")).toBeInTheDocument();
    expect(screen.getByText("Same in every clip")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Hear the crowd" }));
    await waitFor(() => expect(player.start).toHaveBeenCalledWith(expect.objectContaining({ masterUrl: "/api/projects/p1/export/preview?which=clip&clip_id=k1", cameraUrl: null, loop: false })));
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(player.stop).toHaveBeenCalled();
  });
});

it("Hear asks for a new mix after another level, or a new length", () => {
  crowd = { camera_id: "c1", level: "high", custom_db: -15 };
  const el = (clip: Clip) => <ClipCrowdSection projectId="p1" clip={clip} cameras={CAMS} hook={{ crowd, setCrowd } as unknown as ClipsHook} roomCameraId="c2" off={false} player={player} />;
  const { rerender } = render(el(CLIP));
  const hear = () => {
    fireEvent.click(screen.getByRole("button", { name: "Hear the crowd" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  };
  hear();
  hear();
  crowd = { ...crowd, level: "low" };
  rerender(el(CLIP));
  hear();
  rerender(el({ ...CLIP, end: 140 }));
  hear();
  const [a, again, low, longer] = player.start.mock.calls.map(([s]) => s.version);
  expect(again).toBe(a); // nothing changed: the clip already here plays
  expect(new Set([a, low, longer]).size).toBe(3);
});

describe("Clip panel: one sound at a time", () => {
  const playing = () => {
    crowd = { camera_id: "c1", level: "high", custom_db: -15 };
    const onHear = vi.fn();
    const el = (setPlays: boolean) => (
      <ClipCrowdSection projectId="p1" clip={CLIP} cameras={CAMS} hook={{ crowd, setCrowd } as unknown as ClipsHook} roomCameraId="c2" off={false} player={player} setPlays={setPlays} onHear={onHear} />
    );
    const r = render(el(false));
    fireEvent.click(screen.getByRole("button", { name: "Hear the crowd" }));
    expect(onHear).toHaveBeenCalled(); // the clip stops
    return { ...r, el };
  };
  it("Space stops Hear and never reaches the clip's transport", () => {
    playing();
    const transport = vi.fn();
    window.addEventListener("keydown", transport);
    fireEvent.keyDown(document.body, { key: " ", code: "Space" });
    window.removeEventListener("keydown", transport);
    expect(transport).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Hear the crowd" })).toBeInTheDocument();
  });
  it("the clip starting to play, or another level, stops Hear", () => {
    const { rerender, el } = playing();
    rerender(el(true));
    expect(screen.getByRole("button", { name: "Hear the crowd" })).toBeInTheDocument();
    rerender(el(false));
    fireEvent.click(screen.getByRole("button", { name: "Hear the crowd" }));
    expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();
    crowd = { ...crowd, level: "low" };
    rerender(el(false));
    expect(screen.getByRole("button", { name: "Hear the crowd" })).toBeInTheDocument();
  });
});

describe("Clip panel: the clips' sound", () => {
  it("Remove the PA and Ride the music show while the crowd is on, and go to the clips hook", () => {
    crowd = { camera_id: "c1", level: "low", custom_db: -15, remove_pa: true, ride: true };
    mount();
    // the clips follow the full set's way of removing the PA: no method choice here
    expect(screen.queryByRole("radiogroup", { name: "How to remove the PA" })).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: "Remove the PA" }));
    expect(setCrowd).toHaveBeenCalledWith({ remove_pa: false });
    fireEvent.click(screen.getByRole("switch", { name: "Ride the music" }));
    expect(setCrowd).toHaveBeenCalledWith({ ride: false });
  });

  it("with the crowd off there is nothing to shape", () => {
    mount();
    expect(screen.queryByRole("switch", { name: "Remove the PA" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "Ride the music" })).toBeNull();
  });

  it("Loudness: Off / YouTube / Custom, the custom value as presets", () => {
    crowd = { camera_id: null, level: "off", custom_db: -15, loudness: "custom", loudness_custom_lufs: -14 };
    mount();
    const loud = screen.getByRole("radiogroup", { name: "Loudness" });
    expect(within(loud).getByRole("radio", { name: "Custom" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(within(loud).getByRole("radio", { name: "YouTube" }));
    expect(setCrowd).toHaveBeenCalledWith({ loudness: "youtube" });
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Loudness level" })).getByRole("radio", { name: "−12" }));
    expect(setCrowd).toHaveBeenCalledWith({ loudness_custom_lufs: -12 });
  });
});
