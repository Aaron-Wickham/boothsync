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

/**
 * The master audio is the clock; every camera proxy follows it through its sync mapping.
 * Called on every animation frame while playing, and directly on seeks.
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

  constructor(clock: Clock, followers: Follower[]) {
    this.clock = clock;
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
    if (changed.length) this.place(changed, this.clock.currentTime);
  }

  tick(): void {
    const masterT = this.clock.currentTime;
    const paused = this.clock.paused;
    for (const f of this.followers) {
      const v = f.video;
      const recT = toRecording(f.sync, masterT);
      if (recT < 0 || recT > f.duration) {
        if (!v.paused) v.pause();
        this.outside.add(f.recId);
        continue;
      }
      this.outside.delete(f.recId);
      // pause first: a follower mid-seek must still stop with the master
      if (paused && !v.paused) v.pause();
      if (v.seeking) continue;
      const err = recT - v.currentTime; // > 0: the video is behind
      if (Math.abs(err) > HARD_SEEK_S) {
        v.currentTime = recT;
        v.playbackRate = 1;
      } else if (Math.abs(err) > IN_SYNC_S && !paused) {
        v.playbackRate = 1 + Math.sign(err) * Math.min(MAX_RATE_DELTA, Math.abs(err) * 2);
      } else {
        v.playbackRate = 1;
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
    for (const f of list) {
      this.reasserted.delete(f.recId);
      const recT = toRecording(f.sync, masterT);
      if (recT < 0 || recT > f.duration) {
        this.outside.add(f.recId);
        if (!f.video.paused) f.video.pause();
        continue;
      }
      this.outside.delete(f.recId);
      if (paused && !f.video.paused) f.video.pause();
      f.video.currentTime = recT;
      f.video.playbackRate = 1;
    }
  }
}
