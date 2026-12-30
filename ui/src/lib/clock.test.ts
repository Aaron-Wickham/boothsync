// @vitest-environment node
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

  it("a drag moves the time and leaves the audio alone until it lands or plays", () => {
    const { c, a } = setup();
    c.currentTime = 42;
    c.dragTo(60);
    c.dragTo(500); // past the end: held at the last footage
    expect(c.currentTime).toBe(110);
    c.dragTo(70);
    expect([c.currentTime, a!.currentTime]).toEqual([70, 42]);
    c.currentTime = 71;
    expect([c.currentTime, a!.currentTime]).toEqual([71, 71]);
    c.dragTo(80);
    c.play();
    expect([c.currentTime, a!.currentTime, a!.paused]).toEqual([80, 80, false]);
    c.dragTo(90); // playing: a plain move
    expect(a!.currentTime).toBe(90);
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

  it("an unchanged setBounds while playing never touches the audio", () => {
    const { c, a } = setup();
    c.currentTime = 50;
    c.play();
    c.onAudioPlaying();
    const writes = countWrites(a!);
    c.setBounds(100, { start: -10, end: 110 }); // same values, new object (a re-render)
    c.setBounds(100, { start: -10, end: 120 }); // changed, but t is still in range
    c.setAudio(a);
    expect(writes()).toBe(0);
    expect(c.paused).toBe(false);
  });

  it("a seek while playing from the tail back into the master hands over to the audio", () => {
    const { c, a } = setup();
    c.currentTime = 105;
    c.play();
    a!.play.mockClear();
    c.currentTime = 40;
    expect(a!.currentTime).toBe(40);
    expect(a!.play).toHaveBeenCalled();
    expect(c.currentTime).toBe(40);
  });

  it("hand-over at master 0 within a frame plays from the parked position without seeking, stalled until the audio plays", () => {
    const { c, a, advance } = setup();
    c.currentTime = -1;
    c.play();
    advance(1.01);
    const writes = countWrites(a!);
    c.update();
    expect(writes()).toBe(0); // parked at 0, 10 ms away: no seek
    expect(a!.play).toHaveBeenCalled();
    expect(c.running).toBe(true);
    expect(c.paused).toBe(true); // stalled: followers are held
    c.onAudioPlaying();
    expect(c.paused).toBe(false);
  });

  it("uses the audio's real duration for the end hand-over when it differs from the metadata", () => {
    const { c, a } = setup();
    (a as { duration?: number }).duration = 95;
    c.currentTime = 97;
    expect(a!.play).not.toHaveBeenCalled();
    c.play();
    expect(a!.play).not.toHaveBeenCalled(); // 97 is the tail of a 95 s file
    expect(c.currentTime).toBe(97);
  });

  it("a rejected play() at the hand-over stops the clock and reports it, never freezing silently", async () => {
    const { c, a, advance } = setup();
    const failed = vi.fn();
    c.onPlayError = failed;
    a!.play.mockImplementation(() => Promise.reject(new Error("NotAllowedError")));
    c.currentTime = -1;
    c.play();
    advance(1.5);
    c.update();
    await Promise.resolve();
    await Promise.resolve();
    expect(failed).toHaveBeenCalled();
    expect(c.running).toBe(false);
    expect(c.paused).toBe(true);
  });

  it("clears stalled when play() resolves, even without a playing event", async () => {
    const { c, a } = setup();
    a!.play.mockImplementation(() => {
      a!.paused = false;
      return Promise.resolve();
    });
    c.currentTime = 10;
    c.play();
    expect(c.paused).toBe(true);
    await flush();
    expect(c.paused).toBe(false);
  });

  it("a play() resolving after pause or a switch to virtual time changes nothing", async () => {
    const { c, a } = setup();
    const d = deferred();
    a!.play.mockImplementation(() => d.promise);
    c.currentTime = 10;
    c.play();
    c.pause();
    d.resolve();
    await flush();
    expect(c.running).toBe(false);
    expect(c.paused).toBe(true);
  });

  it("only the latest play() counts: a superseded one's result or rejection is ignored", async () => {
    const { c, a } = setup();
    const [first, second, latest] = [deferred(), deferred(), deferred()];
    a!.play
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise)
      .mockImplementationOnce(() => latest.promise);
    const failed = vi.fn();
    c.onPlayError = failed;
    c.currentTime = 10;
    c.play();
    c.pause();
    c.play();
    c.pause();
    c.play();
    first.resolve();
    await flush();
    expect(c.paused).toBe(true); // still waiting on the latest play()
    second.reject(new Error("NotAllowedError"));
    await flush();
    expect(failed).not.toHaveBeenCalled();
    expect(c.running).toBe(true);
    latest.resolve();
    await flush();
    expect(c.paused).toBe(false);
  });

  it("ignores an AbortError from play(): the pause that caused it is handled elsewhere", async () => {
    const { c, a } = setup();
    const failed = vi.fn();
    c.onPlayError = failed;
    a!.play.mockImplementation(() => Promise.reject(new DOMException("interrupted by pause()", "AbortError")));
    c.currentTime = 10;
    c.play();
    await flush();
    expect(failed).not.toHaveBeenCalled();
    expect(c.running).toBe(true);
  });
});

const flush = async () => {
  for (let i = 0; i < 3; i++) await Promise.resolve();
};

function deferred() {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  promise.catch(() => {});
  return { promise, resolve, reject };
}

/** Counts writes to currentTime from now on. */
function countWrites(a: AudioLike): () => number {
  let n = 0;
  let v = a.currentTime;
  Object.defineProperty(a, "currentTime", {
    get: () => v,
    set: (x: number) => {
      n++;
      v = x;
    },
    configurable: true,
  });
  return () => n;
}

describe("MasterClock output latency (U27)", () => {
  const audio = () => ({ currentTime: 10, paused: true, duration: 100, play() {}, pause() {} });
  it("has none by default: a plain <audio>'s time is already what is heard", () => {
    const c = new MasterClock(audio(), { masterDuration: 100, extent: { start: -5, end: 105 } });
    expect(c.outputLatency).toBe(0);
  });
  it("reads its source while the audio is the clock, and is 0 on the silent virtual clock", async () => {
    const { contextLatency } = await import("./outputLatency");
    const ctx = { baseLatency: 0.01, outputLatency: 0.19 };
    const c = new MasterClock(audio(), { masterDuration: 100, extent: { start: -5, end: 105 }, latency: () => contextLatency(ctx) });
    expect(c.outputLatency).toBeCloseTo(0.2, 6);
    c.currentTime = -2; // before the master: nothing is heard
    expect(c.outputLatency).toBe(0);
    c.currentTime = 10;
    c.setLatencySource(() => NaN);
    expect(c.outputLatency).toBe(0);
    c.setLatencySource(null);
    expect(c.outputLatency).toBe(0);
  });
  it("contextLatency adds what the browser exposes and ignores what it doesn't", async () => {
    const { contextLatency } = await import("./outputLatency");
    expect(contextLatency({ baseLatency: 0.005, outputLatency: 0.15 })).toBeCloseTo(0.155, 6);
    expect(contextLatency({ baseLatency: 0.005 })).toBeCloseTo(0.005, 6);
    expect(contextLatency({ outputLatency: NaN })).toBe(0);
    expect(contextLatency(null)).toBe(0);
  });
});
