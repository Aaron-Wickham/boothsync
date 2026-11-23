import type { SyncResult } from "../api/types";
import { toRecording } from "./syncMap";

/** The part of an HTMLMediaElement the controller drives (a plain object in tests: jsdom has no media). */
export interface FollowerVideo {
  currentTime: number;
  playbackRate: number;
  paused: boolean;
  /** True while a seek is in flight: no correction then, or a slow seek would be re-issued every frame. */
  seeking?: boolean;
  play(): void;
  pause(): void;
}

export interface Clock {
  currentTime: number;
  paused: boolean;
  /**
   * Seconds by which `currentTime` runs ahead of what is being heard right now (the sound still on its
   * way to the speakers or headphones), when the clock knows it; absent or 0 otherwise. While playing,
   * the pictures are put on the frame of what is heard, not of what was just handed to the output.
   * See lib/outputLatency.ts for which clocks have one.
   */
  outputLatency?: number;
}

export interface Follower {
  recId: string;
  sync: SyncResult;
  /** Recording duration, seconds. */
  duration: number;
  video: FollowerVideo;
}

/** Beyond this the follower jumps instead of converging. */
export const HARD_SEEK_S = 0.15;
/** Within this the follower plays at 1×. */
export const IN_SYNC_S = 0.01;
const MAX_RATE_DELTA = 0.05;
/** A landed seek this close to the target counts as exact. */
const SEEK_TOLERANCE_S = 1e-3;
/** The longest a seek is aimed ahead, however slow the last ones were. */
export const MAX_SEEK_LEAD_S = 2;
/** An output latency beyond this is a wrong reading, not a device. */
const MAX_LATENCY_S = 1;

/** Set a media property only when it differs: every write to `playbackRate` makes the browser re-time its pipeline, even to the same value. */
function setRate(v: FollowerVideo, rate: number) {
  if (v.playbackRate !== rate) v.playbackRate = rate;
}

/**
 * The master audio is the clock; every camera proxy follows it through its sync mapping.
 * Called on every animation frame while playing, and directly on seeks.
 *
 * A follower far off its frame jumps there (a hard seek). A seek takes time, and while it runs the
 * master plays on: a jump aimed at where the master was lands late by the time it took, which on a slow
 * proxy is far enough to jump again, for good (audit U27). So each follower's seeks are timed, and a
 * jump made while playing is aimed that far ahead: it lands where the master will be.
 */
/** What makes a follower's target change: its mapping, its length and its element. */
const signature = (f: Follower) => `${f.sync.offset_s}|${f.sync.drift_ppm}|${f.sync.nudge_s}|${f.duration}`;

export class PlaybackController {
  private clock: Clock;
  private followers: Follower[] = [];
  private known = new Map<string, { sig: string; video: FollowerVideo }>();
  /** Followers whose current seek was already corrected once after landing (no seek/seeked loop). */
  private reasserted = new Set<string>();
  /** Recordings with no footage at the current master time ("No footage here"). */
  readonly outside = new Set<string>();
  /** Per follower: when its running hard seek was issued (ms), and how long its seeks take (s, smoothed). */
  private seekAt = new Map<string, number>();
  private seekTook = new Map<string, number>();
  private readonly now: () => number;
  /**
   * Program mode (audit U4): the recordings that play; the rest are held paused (still mounted, so a switch
   * is a frame away). null: every follower plays (Cameras mode).
   */
  private focus: ReadonlySet<string> | null = null;

  constructor(clock: Clock, followers: Follower[], opts: { now?: () => number } = {}) {
    this.clock = clock;
    this.now = opts.now ?? (() => performance.now());
    // the initial list is taken as it stands; later changes are placed by setFollowers()
    this.followers = followers;
    for (const f of followers) this.known.set(f.recId, { sig: signature(f), video: f.video });
  }

  /**
   * Replace the follower list. Only a new element, or a changed mapping or duration, is put on its
   * frame; an unchanged list (a re-render) touches nothing, so playback is never jolted by it.
   */
  setFollowers(followers: Follower[]): void {
    const changed: Follower[] = [];
    const next = new Map<string, { sig: string; video: FollowerVideo }>();
    for (const f of followers) {
      const sig = signature(f);
      const before = this.known.get(f.recId);
      if (!before || before.sig !== sig || before.video !== f.video) changed.push(f);
      next.set(f.recId, { sig, video: f.video });
    }
    this.followers = followers;
    this.known = next;
    for (const id of [...this.outside]) if (!next.has(id)) this.outside.delete(id);
    for (const id of [...this.seekTook.keys()]) if (!next.has(id)) this.seekTook.delete(id);
    for (const id of [...this.seekAt.keys()]) if (!next.has(id)) this.seekAt.delete(id);
    if (changed.length) this.place(changed, this.clock.currentTime);
  }

  /**
   * Which followers play while playing: the camera on air and the next cut's, a second ahead, so it has
   * found its frame by the time it is cut to. null: all of them. A seek or a stop still places every one.
   */
  setFocus(recIds: ReadonlySet<string> | null): void {
    this.focus = recIds;
  }

  /** How far ahead a hard seek of this follower is aimed (s): how long its seeks have been taking. 0 until one was timed. */
  seekLead(recId: string): number {
    return Math.min(MAX_SEEK_LEAD_S, this.seekTook.get(recId) ?? 0);
  }

  /** The master time the pictures show: what is heard now while playing, the playhead itself when stopped. */
  private shownTime(masterT: number, paused: boolean): number {
    const lat = this.clock.outputLatency;
    return paused || lat === undefined || !Number.isFinite(lat) || lat <= 0 ? masterT : masterT - Math.min(MAX_LATENCY_S, lat);
  }

  /** A hard seek of ours has landed: remember how long it took (smoothed, so one slow seek doesn't overshoot the next). */
  private landed(recId: string): void {
    const at = this.seekAt.get(recId);
    if (at === undefined) return;
    this.seekAt.delete(recId);
    const took = Math.max(0, (this.now() - at) / 1000);
    const before = this.seekTook.get(recId);
    this.seekTook.set(recId, before === undefined ? took : before * 0.5 + took * 0.5);
  }

  tick(): void {
    const paused = this.clock.paused;
    const masterT = this.shownTime(this.clock.currentTime, paused);
    for (const f of this.followers) {
      const v = f.video;
      const recT = toRecording(f.sync, masterT);
      if (recT < 0 || recT > f.duration) {
        if (!v.paused) v.pause();
        this.outside.add(f.recId);
        this.seekAt.delete(f.recId);
        continue;
      }
      this.outside.delete(f.recId);
      if (!paused && this.focus && !this.focus.has(f.recId)) {
        // not on air and not next: held where it is, decoding nothing (placed again on a seek or a stop)
        if (!v.paused) v.pause();
        this.seekAt.delete(f.recId);
        continue;
      }
      // pause first: a follower mid-seek must still stop with the master
      if (paused && !v.paused) v.pause();
      if (v.seeking) continue;
      this.landed(f.recId);
      const err = recT - v.currentTime; // > 0: the video is behind
      if (Math.abs(err) > HARD_SEEK_S) {
        // playing: aim where the master will be once the seek has landed; stopped: the frame itself
        const lead = paused ? 0 : this.seekLead(f.recId);
        v.currentTime = Math.min(f.duration, recT + lead);
        if (!paused) this.seekAt.set(f.recId, this.now());
        setRate(v, 1);
      } else if (Math.abs(err) > IN_SYNC_S && !paused) {
        setRate(v, 1 + Math.sign(err) * Math.min(MAX_RATE_DELTA, Math.abs(err) * 2));
      } else {
        setRate(v, 1);
      }
      if (!paused && v.paused) v.play();
    }
  }

  /** Move the clock and put every follower exactly on its frame. */
  seek(masterT: number): void {
    this.clock.currentTime = masterT;
    this.seekFollowers(this.clock.currentTime);
  }

  /** Followers only (the throttled part of a scrub); the clock moves separately. */
  seekFollowers(masterT: number): void {
    this.place(this.followers, masterT);
  }

  /**
   * A follower finished a seek. While the master is paused, the tile must show exactly
   * toRecording(sync, masterT): re-assert the pause, and the target once if the seek landed elsewhere.
   */
  onSeeked(recId: string): void {
    if (!this.clock.paused) return;
    const f = this.followers.find((x) => x.recId === recId);
    if (!f) return;
    const v = f.video;
    if (!v.paused) v.pause();
    const recT = toRecording(f.sync, this.clock.currentTime);
    if (recT < 0 || recT > f.duration || this.reasserted.has(recId)) return;
    this.reasserted.add(recId);
    if (Math.abs(v.currentTime - recT) > SEEK_TOLERANCE_S) v.currentTime = recT;
  }

  private place(list: Follower[], masterT: number): void {
    const paused = this.clock.paused;
    const shownT = this.shownTime(masterT, paused);
    for (const f of list) {
      this.reasserted.delete(f.recId);
      this.seekAt.delete(f.recId); // a seek asked for from outside is not one of ours to time
      const recT = toRecording(f.sync, shownT);
      if (recT < 0 || recT > f.duration) {
        this.outside.add(f.recId);
        if (!f.video.paused) f.video.pause();
        continue;
      }
      this.outside.delete(f.recId);
      if (paused && !f.video.paused) f.video.pause();
      f.video.currentTime = recT;
      setRate(f.video, 1);
    }
  }
}
