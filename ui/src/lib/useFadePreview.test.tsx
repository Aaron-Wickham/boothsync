import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportPreviewUrl } from "../api/client";
import type { AuditionPlayer } from "./audition";
import { pictureOpacity, type FadePlan } from "./exportFades";
import { useFadePreview, windowStart } from "./useFadePreview";

const plan: FadePlan = { start: -14.6, end: 1899.33, musicStart: 0.4, musicEnd: 1884.33, picture: 1, room: 1, cross: 2 };

function fakePlayer() {
  let ended = () => {};
  const p = {
    prime: vi.fn(),
    start: vi.fn<AuditionPlayer["start"]>().mockResolvedValue(undefined),
    stop: vi.fn(),
    position: vi.fn<() => number | null>(() => 0),
    header: vi.fn<(name: string) => string | null>(() => "-14.600000"),
    onEnded: vi.fn((cb: () => void) => {
      ended = cb;
    }),
    dispose: vi.fn(),
    end: () => ended(),
  };
  return p;
}

let frames: FrameRequestCallback[] = [];
const flushFrame = () => {
  const due = frames;
  frames = [];
  act(() => due.forEach((f) => f(0)));
};

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames[id - 1] = () => {};
  });
});
afterEach(() => vi.unstubAllGlobals());

function setup(player = fakePlayer(), p: FadePlan | null = plan) {
  const onFrame = vi.fn();
  const onStop = vi.fn();
  const onError = vi.fn();
  const r = renderHook(({ version }) => useFadePreview({ projectId: "p1", plan: p, version, player, onFrame, onStop, onError }), {
    initialProps: { version: "v1" },
  });
  return { ...r, player, onFrame, onStop, onError };
}

describe("useFadePreview", () => {
  it("plays the engine's mix, then each frame puts the playhead at X-Window-Start + position() with the picture's opacity", async () => {
    const { result, player, onFrame } = setup();
    act(() => result.current.toggle("intro"));
    expect(player.prime).toHaveBeenCalledTimes(1); // inside the click
    expect(result.current.playing).toBe("intro");
    const spec = player.start.mock.calls[0][0];
    expect(spec.masterUrl).toContain(exportPreviewUrl("p1", "intro"));
    expect(spec).toMatchObject({ cameraUrl: null, loop: false });
    await act(async () => {});
    expect(player.header).toHaveBeenCalledWith("X-Window-Start");

    player.position.mockReturnValue(0.5);
    flushFrame();
    expect(onFrame).toHaveBeenLastCalledWith(-14.1, pictureOpacity(-14.1, plan));
    expect(onFrame.mock.lastCall![1]).toBeCloseTo(Math.SQRT1_2, 6);

    player.position.mockReturnValue(3);
    flushFrame();
    expect(onFrame.mock.lastCall![0]).toBeCloseTo(-11.6, 9);
    expect(onFrame.mock.lastCall![1]).toBe(1);
  });

  it("a second click stops it; the other one switches", async () => {
    const { result, player, onStop, onFrame } = setup();
    act(() => result.current.toggle("intro"));
    await act(async () => {});
    act(() => result.current.toggle("intro"));
    expect(player.stop).toHaveBeenCalled();
    expect(result.current.playing).toBeNull();
    expect(onStop).toHaveBeenCalledTimes(1);
    flushFrame();
    expect(onFrame).not.toHaveBeenCalled();

    act(() => result.current.toggle("intro"));
    act(() => result.current.toggle("outro"));
    expect(result.current.playing).toBe("outro");
    expect(player.start.mock.lastCall![0].masterUrl).toContain(exportPreviewUrl("p1", "outro"));
  });

  it("stops at the clip's end, or when the player has nothing", async () => {
    const { result, player, onStop } = setup();
    act(() => result.current.toggle("outro"));
    await act(async () => {});
    act(() => player.end());
    expect(result.current.playing).toBeNull();
    expect(onStop).toHaveBeenCalledTimes(1);

    act(() => result.current.toggle("outro"));
    await act(async () => {});
    player.position.mockReturnValue(null);
    flushFrame();
    expect(result.current.playing).toBeNull();
    expect(onStop).toHaveBeenCalledTimes(2);
  });

  it("a clip that can't load says so and stops", async () => {
    const player = fakePlayer();
    player.start.mockRejectedValue(new Error("clip 409"));
    const { result, onError, onFrame } = setup(player);
    act(() => result.current.toggle("intro"));
    await act(async () => {});
    expect(result.current.playing).toBeNull();
    expect(onError).toHaveBeenCalledWith("intro");
    expect(onFrame).not.toHaveBeenCalled();
  });

  it("a new URL once the settings change, so a changed fade is never played from the cache", async () => {
    const { result, player, rerender } = setup();
    act(() => result.current.toggle("intro"));
    act(() => result.current.stop());
    rerender({ version: "v2" });
    act(() => result.current.toggle("intro"));
    const [a, b] = player.start.mock.calls.map((c) => c[0].masterUrl);
    expect(a).not.toBe(b);
  });

  it("without the header it falls back to the engine's window", async () => {
    const player = fakePlayer();
    player.header.mockReturnValue(null);
    const { result, onFrame } = setup(player);
    act(() => result.current.toggle("intro"));
    await act(async () => {});
    player.position.mockReturnValue(1);
    flushFrame();
    expect(onFrame.mock.lastCall![0]).toBeCloseTo(windowStart("intro", plan) + 1, 9);
    expect(windowStart("intro", plan)).toBeCloseTo(-14.6, 9); // max(S, M0 + x + 2 - 30)
    expect(windowStart("outro", plan)).toBeCloseTo(1880.33, 9); // M1 - x - 2
  });

  it("stops the sound on unmount", async () => {
    const { result, player, unmount } = setup();
    act(() => result.current.toggle("intro"));
    await act(async () => {});
    unmount();
    expect(player.stop).toHaveBeenCalled();
  });
});
