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
