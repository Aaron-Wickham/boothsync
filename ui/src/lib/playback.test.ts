// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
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

  it("speeds up a follower 0.05 s behind (rate 1 + min(0.05, err*2))", () => {
    const { c, v } = setup(600, -0.05);
    c.tick();
    expect(v.playbackRate).toBeGreaterThan(1);
    expect(v.playbackRate).toBeCloseTo(1.05, 6);
  });

  it("slows a follower 0.02 s ahead in proportion to the error", () => {
    const { c, v } = setup(600, 0.02);
    c.tick();
    expect(v.playbackRate).toBeCloseTo(1 - 0.04, 6);
  });

  it("hard-seeks a follower 0.5 s off to the exact rec_t", () => {
    const { c, v, target } = setup(600, 0.5);
    c.tick();
    expect(v.currentTime).toBe(target);
    expect(v.playbackRate).toBe(1);
  });

  it("does not re-seek a follower whose seek is still in flight", () => {
    const { c, v, target } = setup(600, 0.5);
    (v as { seeking?: boolean }).seeking = true;
    c.tick();
    expect(v.currentTime).toBe(target + 0.5);
  });

  it("leaves rate at 1 within 10 ms", () => {
    const { c, v } = setup(600, 0.005);
    v.playbackRate = 1.03;
    c.tick();
    expect(v.playbackRate).toBe(1);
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

  it("seekFollowers() leaves the clock alone (scrub throttle)", () => {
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

  it("writes playbackRate only when it changes", () => {
    const r = slowRig(0);
    for (let i = 0; i < 600; i++) r.frame();
    // in sync at 1x for ten seconds: the rate is touched a handful of times while it converges, not once a frame
    expect(r.rateWrites()).toBeLessThan(20);
    const { c, v } = setup(600, 0);
    let writes = 0;
    let rate = 1;
    Object.defineProperty(v, "playbackRate", { get: () => rate, set: (x: number) => (writes++, (rate = x)) });
    for (let i = 0; i < 100; i++) c.tick();
    expect(writes).toBe(0);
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
