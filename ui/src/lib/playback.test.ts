// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SyncResult } from "../api/types";
import { PlaybackController, type Follower, type FollowerVideo } from "./playback";
import { toRecording } from "./syncMap";

const syncOf = (over: Partial<SyncResult> = {}): SyncResult => ({
  offset_s: -64.68, drift_ppm: -17.8, confidence: 0.97, status: "ok", windows: [], nudge_s: 0, reasons: [], decision_rev: 0, accepted_overlaps: [], ...over,
});

function video(currentTime = 0, paused = true): FollowerVideo & { play: ReturnType<typeof vi.fn>; pause: ReturnType<typeof vi.fn> } {
  const v = {
    currentTime,
    playbackRate: 1,
    paused,
    play: vi.fn(() => {
      v.paused = false;
    }),
    pause: vi.fn(() => {
      v.paused = true;
    }),
  };
  return v;
}

function setup(masterT: number, offsetFromTarget: number, opts: { paused?: boolean; duration?: number; sync?: SyncResult } = {}) {
  const sync = opts.sync ?? syncOf();
  const clock = { currentTime: masterT, paused: opts.paused ?? false };
  const target = toRecording(sync, masterT);
  const v = video(target + offsetFromTarget, false);
  const f: Follower = { recId: "r1", sync, duration: opts.duration ?? 1980, video: v };
  const c = new PlaybackController(clock, [f]);
  return { c, v, clock, target, sync };
}

describe("PlaybackController", () => {
  it("Program mode (audit U4): only the focused followers play; the rest are held paused, and play again once focused", () => {
    const sync = syncOf();
    const clock = { currentTime: 600, paused: false };
    const t = toRecording(sync, 600);
    const onAir = video(t, true);
    const other = video(t, true);
    const c = new PlaybackController(clock, [
      { recId: "a", sync, duration: 1980, video: onAir },
      { recId: "b", sync, duration: 1980, video: other },
    ]);
    c.setFocus(new Set(["a"]));
    c.tick();
    expect(onAir.paused).toBe(false);
    expect(other.paused).toBe(true);
    expect(other.play).not.toHaveBeenCalled();
    // the next cut's camera, a second ahead: it is put on its frame and plays before it is cut to
    clock.currentTime = 605;
    c.setFocus(new Set(["a", "b"]));
    c.tick();
    expect(other.currentTime).toBeCloseTo(toRecording(sync, 605), 6);
    expect(other.paused).toBe(false);
    // Cameras mode: every follower plays
    c.setFocus(null);
    c.tick();
    expect(onAir.paused).toBe(false);
    expect(other.paused).toBe(false);
  });

  it("hard-seeks a follower 0.5 s off to the exact rec_t", () => {
    const { c, v, target } = setup(600, 0.5);
    c.tick();
    expect(v.currentTime).toBe(target);
  });

  it("does not re-seek a follower whose seek is still in flight", () => {
    const { c, v, target } = setup(600, 0.5);
    (v as { seeking?: boolean }).seeking = true;
    c.tick();
    expect(v.currentTime).toBe(target + 0.5);
  });

  it("pauses and flags a follower when master time is before the recording starts", () => {
    // offset +100: the camera starts 100 s into the master
    const { c, v } = setup(30, 0, { sync: syncOf({ offset_s: 100, drift_ppm: 0 }) });
    c.tick();
    expect(v.pause).toHaveBeenCalled();
    expect(c.outside.has("r1")).toBe(true);
  });

  it("pauses and flags a follower past its last frame", () => {
    const { c, v } = setup(1900, 0, { sync: syncOf({ offset_s: 0, drift_ppm: 0 }), duration: 1800 });
    c.tick();
    expect(v.pause).toHaveBeenCalled();
    expect(c.outside.has("r1")).toBe(true);
  });

  it("clears the flag and plays again once the master is back inside the recording", () => {
    const { c, v, clock } = setup(30, 0, { sync: syncOf({ offset_s: 100, drift_ppm: 0 }) });
    c.tick();
    clock.currentTime = 150;
    c.tick();
    expect(c.outside.has("r1")).toBe(false);
    expect(v.currentTime).toBe(50); // far off: hard seek
    expect(v.play).toHaveBeenCalled();
  });

  it("applies the nudge through toRecording", () => {
    const sync = syncOf({ offset_s: 10, drift_ppm: 0, nudge_s: 0.5 });
    const { c, v } = setup(20, 1, { sync });
    c.tick();
    expect(v.currentTime).toBeCloseTo(9.5, 9);
  });

  it("pauses followers while the master is paused", () => {
    const { c, v } = setup(600, 0, { paused: true });
    c.tick();
    expect(v.pause).toHaveBeenCalled();
    expect(v.play).not.toHaveBeenCalled();
  });

  it("starts a paused follower while the master plays", () => {
    const { c, v } = setup(600, 0);
    v.paused = true;
    c.tick();
    expect(v.play).toHaveBeenCalledTimes(1);
  });

  it("seek() moves the clock and every follower to its exact rec_t", () => {
    const { c, v, clock, sync } = setup(600, 0);
    c.seek(1200);
    expect(clock.currentTime).toBe(1200);
    expect(v.currentTime).toBe(toRecording(sync, 1200));
  });

  it("seekFollowers() leaves the clock alone", () => {
    const { c, v, clock, sync } = setup(600, 0);
    c.seekFollowers(700);
    expect(clock.currentTime).toBe(600);
    expect(v.currentTime).toBe(toRecording(sync, 700));
  });

  it("setFollowers() replaces the list and forgets flags for removed ones", () => {
    const { c } = setup(30, 0, { sync: syncOf({ offset_s: 100, drift_ppm: 0 }) });
    c.tick();
    c.setFollowers([]);
    expect(c.outside.size).toBe(0);
  });

  it("pauses a follower that is mid-seek when the master is paused", () => {
    const { c, v } = setup(600, 0.5, { paused: true });
    (v as { seeking?: boolean }).seeking = true;
    c.tick();
    expect(v.pause).toHaveBeenCalled();
  });

  it("seekFollowers() pauses followers while the clock is paused", () => {
    const { c, v } = setup(600, 0, { paused: true });
    c.seekFollowers(700);
    expect(v.pause).toHaveBeenCalled();
  });

  it("onSeeked() re-asserts pause and the exact target while paused, once per seek", () => {
    const { c, v, clock, sync } = setup(600, 0, { paused: true });
    c.seek(700);
    v.paused = false;
    v.currentTime = toRecording(sync, 700) + 0.04; // the browser landed elsewhere and resumed
    c.onSeeked("r1");
    expect(v.pause).toHaveBeenCalled();
    expect(v.currentTime).toBe(toRecording(sync, clock.currentTime));
    v.currentTime += 0.04;
    c.onSeeked("r1"); // second seeked of the same seek: no loop
    expect(v.currentTime).toBeCloseTo(toRecording(sync, 700) + 0.04);
  });

  it("setFollowers() seeks only new or changed followers, never on an unchanged re-render", () => {
    const { c, v, sync } = setup(600, 0, { paused: true });
    const f: Follower = { recId: "r1", sync, duration: 1980, video: v };
    c.setFollowers([f]);
    v.currentTime = 1; // as if the browser moved it
    c.setFollowers([{ ...f }]); // same recording, same mapping, same element
    expect(v.currentTime).toBe(1);
    c.setFollowers([{ ...f, sync: { ...sync, nudge_s: 1 / 30 } }]); // a nudge landed
    expect(v.currentTime).toBeCloseTo(toRecording({ ...sync, nudge_s: 1 / 30 }, 600));
    const v2 = video(0);
    c.setFollowers([{ ...f, sync: { ...sync, nudge_s: 1 / 30 }, video: v2 }]); // a new element
    expect(v2.currentTime).toBeCloseTo(toRecording({ ...sync, nudge_s: 1 / 30 }, 600));
  });
});

describe("PlaybackController: slow seeks and output latency (U27)", () => {
  /** A proxy whose seeks take `seekS` of wall time, driven by a fake clock; the master plays on meanwhile. */
  function slowRig(seekS: number) {
    const sync = syncOf({ offset_s: 0, drift_ppm: 0 });
    let nowMs = 0;
    const clock = { currentTime: 100, paused: false };
    let landAt: number | null = null;
    let pendingT = 0;
    let shown = 50; // far from its frame
    let seeks = 0;
    let rateWrites = 0;
    let rate = 1;
    const v: FollowerVideo = {
      get currentTime() {
        return shown;
      },
      set currentTime(t: number) {
        seeks++;
        pendingT = t;
        landAt = nowMs + seekS * 1000;
      },
      get playbackRate() {
        return rate;
      },
      set playbackRate(r: number) {
        rateWrites++;
        rate = r;
      },
      get seeking() {
        return landAt !== null;
      },
      paused: false,
      play: () => void (v.paused = false),
      pause: () => void (v.paused = true),
    };
    const c = new PlaybackController(clock, [{ recId: "r1", sync, duration: 5000, video: v }], { now: () => nowMs });
    /** one animation frame: time passes for the master, the playing video and a seek in flight */
    const frame = (dt = 1 / 60) => {
      nowMs += dt * 1000;
      clock.currentTime += dt;
      if (landAt !== null && nowMs >= landAt) {
        shown = pendingT;
        landAt = null;
      } else if (landAt === null && !v.paused) shown += dt * rate;
      c.tick();
    };
    return { c, clock, frame, seeks: () => seeks, rateWrites: () => rateWrites, err: () => clock.currentTime - shown };
  }

  it("a proxy that takes 0.4 s to seek settles after two seeks instead of seeking for ever", () => {
    const r = slowRig(0.4);
    for (let i = 0; i < 600; i++) r.frame(); // 10 s
    // the first seek lands 0.4 s late (nothing measured yet); the second is aimed 0.4 s ahead and lands on the frame
    expect(r.seeks()).toBe(2);
    expect(Math.abs(r.err())).toBeLessThan(0.05);
    expect(r.c.seekLead("r1")).toBeCloseTo(0.4, 1);
  });

  it("each seek is timed from when it was asked for to when it landed", () => {
    const r = slowRig(0.25);
    for (let i = 0; i < 30; i++) r.frame(); // 0.5 s: the first seek has landed
    expect(r.c.seekLead("r1")).toBeGreaterThan(0.2);
    expect(r.c.seekLead("r1")).toBeLessThan(0.3);
  });

  it("a stopped master is put on the exact frame: no lead", () => {
    const r = slowRig(0.4);
    for (let i = 0; i < 120; i++) r.frame();
    r.clock.paused = true;
    r.c.seek(300);
    for (let i = 0; i < 120; i++) {
      // paused: the master doesn't move
      r.clock.currentTime -= 1 / 60;
      r.frame();
    }
    expect(Math.abs(r.err())).toBeLessThan(1e-6);
  });

  it("the lead never passes the cap or the recording's end", () => {
    const r = slowRig(30);
    for (let i = 0; i < 60 * 70; i++) r.frame();
    expect(r.c.seekLead("r1")).toBeLessThanOrEqual(2);
  });

  it("with a clock that runs ahead of what is heard, the picture shows the frame of what is heard while playing", () => {
    const sync = syncOf({ offset_s: 0, drift_ppm: 0 });
    const clock = { currentTime: 600, paused: false, outputLatency: 0.2 };
    const v = video(0, false);
    const c = new PlaybackController(clock, [{ recId: "r1", sync, duration: 5000, video: v }]);
    c.tick();
    expect(v.currentTime).toBeCloseTo(599.8, 6);
    // stopped: the playhead's own frame, exactly
    clock.paused = true;
    c.seek(600);
    expect(v.currentTime).toBe(600);
  });

  it("no latency, a zero or a nonsense reading changes nothing", () => {
    for (const lat of [undefined, 0, -1, NaN, Infinity]) {
      const sync = syncOf({ offset_s: 0, drift_ppm: 0 });
      const v = video(0, false);
      new PlaybackController({ currentTime: 600, paused: false, outputLatency: lat }, [{ recId: "r1", sync, duration: 5000, video: v }]).tick();
      expect(v.currentTime).toBe(600);
    }
  });
});

describe("PlaybackController: keeping time without the playback rate", () => {
  /** A video as Chromium plays one: it starts `lateS` late after a play or a seek, a seek takes `seekS`. */
  function rig({ lateS = 0.055, seekS = 0.012, drift = 0 } = {}) {
    let nowMs = 0;
    const clock = { currentTime: 100, paused: false };
    let shown = 100;
    let holdS = 0;
    let landAt: number | null = null;
    let to = 0;
    const seeks: number[] = [];
    const rates: number[] = [];
    const v: FollowerVideo = {
      get currentTime() { return shown; },
      set currentTime(t: number) { seeks.push(nowMs); to = t; landAt = nowMs + seekS * 1000; },
      get playbackRate() { return 1; },
      set playbackRate(r: number) { rates.push(r); },
      get seeking() { return landAt !== null; },
      paused: true,
      play: () => { v.paused = false; holdS = lateS; },
      pause: () => void (v.paused = true),
    };
    const c = new PlaybackController(clock, [{ recId: "r1", sync: syncOf({ offset_s: 0, drift_ppm: 0 }), duration: 5000, video: v }], { now: () => nowMs });
    const run = (s: number) => {
      const dt = 1 / 60;
      for (let i = 0; i < Math.round(s * 60); i++) {
        nowMs += dt * 1000;
        if (!clock.paused) clock.currentTime += dt;
        if (landAt !== null) {
          if (nowMs >= landAt) { shown = to; landAt = null; holdS = v.paused ? 0 : lateS; }
        } else if (!v.paused) {
          if (holdS > 0) holdS -= dt;
          else shown += dt * (1 + drift);
        }
        c.tick();
      }
    };
    const stop = () => { clock.paused = true; c.tick(); c.seek(clock.currentTime); run(0.2); };
    return { c, clock, run, stop, late: (x: number) => void (lateS = x), seeks, rates, err: () => clock.currentTime - shown };
  }

  it("a video that starts late is put in time with a few small jumps, then left alone", () => {
    const r = rig();
    r.run(2);
    expect(Math.abs(r.err())).toBeLessThan(0.02);
    expect(r.seeks.length).toBeLessThanOrEqual(3);
    const before = r.seeks.length;
    r.run(30);
    expect(r.seeks.length).toBe(before);
    expect(r.rates).toEqual([]); // every change costs the browser frames
  });

  it("a start that is on time is left alone, also after a jump that ran late", () => {
    const r = rig();
    r.run(2);
    r.stop();
    const before = r.seeks.length;
    r.late(0);
    r.clock.paused = false;
    r.run(2);
    expect(r.seeks.length).toBe(before);
    expect(Math.abs(r.err())).toBeLessThan(0.02);
  });

  it("clocks that part slowly are caught again before it shows", () => {
    const r = rig({ drift: -0.001 }); // 60 ms a minute
    r.run(2);
    for (let i = 0; i < 60; i++) {
      r.run(1);
      expect(Math.abs(r.err())).toBeLessThan(0.05);
    }
    expect(r.seeks.length).toBeLessThan(8);
  });

  it("one that never keeps up doesn't jump all the time", () => {
    const r = rig({ drift: -0.2 });
    r.run(30);
    expect(r.seeks.length).toBeLessThan(60); // about one a second, not one a frame
  });

  it("one that starts very late settles too: ahead on purpose is not out of place", () => {
    const r = rig({ lateS: 0.2, seekS: 0.1 });
    r.run(10);
    expect(Math.abs(r.err())).toBeLessThan(0.08);
    expect(r.seeks.length).toBeLessThan(12);
  });
});

describe("PlaybackController: dragging", () => {
  afterEach(() => void vi.useRealTimers());

  /** Two cameras whose pictures come when the test says so. */
  function rig(withPictures = true) {
    vi.useFakeTimers();
    const clock = { currentTime: 100, paused: true };
    const cams = ["a", "b"].map((recId) => {
      const asked: number[] = [];
      let done: (() => void) | null = null;
      let at = 100;
      const video: FollowerVideo = {
        get currentTime() { return at; },
        set currentTime(t: number) { at = t; asked.push(t); },
        playbackRate: 1, paused: true, play: () => {}, pause: () => {},
        ...(withPictures && { nextPicture: (f: () => void) => void (done = f) }),
      };
      return { recId, asked, video, picture: () => { const f = done; done = null; f?.(); } };
    });
    const c = new PlaybackController(clock, cams.map((k) => ({ recId: k.recId, sync: syncOf({ offset_s: 0, drift_ppm: 0 }), duration: 5000, video: k.video })), { now: () => Date.now() });
    const move = (t: number) => { clock.currentTime = t; c.scrub(t); };
    return { c, a: cams[0], b: cams[1], move };
  }

  it("asks for the next picture once the last one is on screen, for where the drag is by then", () => {
    const { a, b, move } = rig();
    move(200);
    move(210);
    move(220);
    expect(a.asked).toEqual([200]);
    a.picture();
    expect(a.asked).toEqual([200, 220]);
    expect(b.asked).toEqual([200]); // each at its own pace
    a.picture();
    expect(a.asked).toEqual([200, 220]); // the drag is held still: nothing more to ask
  });

  it("a picture that never comes holds the drag up for a moment only", () => {
    const { a, move } = rig();
    move(200);
    move(220);
    vi.advanceTimersByTime(300);
    expect(a.asked).toEqual([200, 220]);
  });

  it("Program mode: a camera that isn't on air moves along less often", () => {
    const { c, a, b, move } = rig();
    c.setFocus(new Set(["a"]));
    for (let i = 0; i < 5; i++) {
      move(200 + i);
      a.picture();
      b.picture();
    }
    expect(a.asked).toEqual([200, 201, 202, 203, 204]);
    expect(b.asked).toEqual([200]);
    vi.advanceTimersByTime(210);
    expect(b.asked).toEqual([200, 204]);
  });

  it("letting go lands every camera on the exact frame, and the drag asks for nothing after it", () => {
    const { c, a, b, move } = rig();
    move(200);
    move(220);
    c.seek(230);
    a.picture();
    vi.advanceTimersByTime(1000);
    expect(a.asked).toEqual([200, 230]);
    expect(b.asked).toEqual([200, 230]);
  });

  it("where the browser can't say a picture is shown, a landed seek counts", () => {
    const { c, a, move } = rig(false);
    move(200);
    move(220);
    c.onSeeked("a");
    expect(a.asked).toEqual([200, 220]);
  });
});
