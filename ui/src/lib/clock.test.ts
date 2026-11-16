import { describe, expect, it, vi } from "vitest";
import { MasterClock, type AudioLike } from "./clock";

function audio(): AudioLike & { play: ReturnType<typeof vi.fn>; pause: ReturnType<typeof vi.fn> } {
  const a = {
    currentTime: 0,
    paused: true,
    ended: false,
    play: vi.fn(() => {
      a.paused = false;
    }),
    pause: vi.fn(() => {
      a.paused = true;
    }),
  };
  return a;
}

/** Master 0..100 s; cameras start 10 s before it and end 10 s after it. */
function setup(withAudio = true) {
  let now = 0;
  const a = withAudio ? audio() : null;
  const c = new MasterClock(a, { masterDuration: 100, extent: { start: -10, end: 110 }, now: () => now });
  return { c, a, advance: (s: number) => (now += s * 1000) };
}

describe("MasterClock: the master audio, extended by a virtual clock over camera pre-roll and tail", () => {
  it("inside the master, time is the audio's", () => {
    const { c, a } = setup();
    c.currentTime = 42;
    expect(a!.currentTime).toBe(42);
    a!.currentTime = 43;
    expect(c.currentTime).toBe(43);
  });

  it("before the master, time is virtual and the audio stays paused", () => {
    const { c, a } = setup();
    c.currentTime = -8;
    expect(c.currentTime).toBe(-8);
    c.play();
    expect(c.paused).toBe(false);
    expect(a!.play).not.toHaveBeenCalled();
  });

  it("virtual time advances with the wall clock while playing, and freezes on pause", () => {
    const { c, advance } = setup();
    c.currentTime = -8;
    c.play();
    advance(3);
    c.update();
    expect(c.currentTime).toBeCloseTo(-5);
    c.pause();
    advance(3);
    expect(c.currentTime).toBeCloseTo(-5);
    expect(c.paused).toBe(true);
  });

  it("crossing master 0 hands over to the audio at the same moment", () => {
    const { c, a, advance } = setup();
    c.currentTime = -2;
    c.play();
    advance(2.5);
    c.update();
    expect(a!.play).toHaveBeenCalled();
    expect(a!.currentTime).toBeCloseTo(0.5);
    a!.currentTime = 0.6;
    expect(c.currentTime).toBe(0.6);
  });

  it("the audio ending hands back to the virtual clock for the tail", () => {
    const { c, a, advance } = setup();
    c.currentTime = 99;
    c.play();
    a!.currentTime = 100;
    a!.ended = true;
    a!.paused = true;
    c.update();
    expect(c.paused).toBe(false);
    advance(4);
    c.update();
    expect(c.currentTime).toBeCloseTo(104);
  });

  it("stops at the end of the extent", () => {
    const { c, advance } = setup();
    c.currentTime = 108;
    c.play();
    advance(5);
    c.update();
    expect(c.paused).toBe(true);
    expect(c.currentTime).toBe(110);
  });

  it("seeking from inside the master to the pre-roll pauses the audio", () => {
    const { c, a } = setup();
    c.currentTime = 50;
    c.play();
    c.currentTime = -5;
    expect(a!.pause).toHaveBeenCalled();
    expect(c.paused).toBe(false);
    expect(c.currentTime).toBe(-5);
  });

  it("clamps seeks to the extent", () => {
    const { c } = setup();
    c.currentTime = -50;
    expect(c.currentTime).toBe(-10);
    c.currentTime = 500;
    expect(c.currentTime).toBe(110);
  });

  it("an external pause of the audio (not ours) stops the clock", () => {
    const { c, a } = setup();
    c.currentTime = 50;
    c.play();
    a!.paused = true;
    expect(c.externalPause()).toBe(true);
    expect(c.paused).toBe(true);
  });

  it("a pause that is ours, or the audio ending, is not external", () => {
    const { c, a } = setup();
    c.currentTime = 50;
    c.play();
    c.pause();
    expect(c.externalPause()).toBe(false);
    c.play();
    a!.ended = true;
    a!.paused = true;
    expect(c.externalPause()).toBe(false);
  });

  it("without audio the whole extent runs on the virtual clock", () => {
    const { c, advance } = setup(false);
    c.currentTime = 50;
    c.play();
    advance(1);
    c.update();
    expect(c.currentTime).toBeCloseTo(51);
  });
});
