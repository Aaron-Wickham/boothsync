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

/**
 * The master audio is the clock; every camera proxy follows it through its sync mapping.
 * Called on every animation frame while playing, and directly on seeks.
 */
export class PlaybackController {
  private clock: Clock;
  private followers: Follower[];
  /** Recordings with no footage at the current master time ("No footage here"). */
  readonly outside = new Set<string>();

  constructor(clock: Clock, followers: Follower[]) {
    this.clock = clock;
    this.followers = followers;
  }

  setFollowers(followers: Follower[]): void {
    this.followers = followers;
    const ids = new Set(followers.map((f) => f.recId));
    for (const id of [...this.outside]) if (!ids.has(id)) this.outside.delete(id);
  }

  tick(): void {
    const masterT = this.clock.currentTime;
    for (const f of this.followers) {
      const v = f.video;
      const recT = toRecording(f.sync, masterT);
      if (recT < 0 || recT > f.duration) {
        if (!v.paused) v.pause();
        this.outside.add(f.recId);
        continue;
      }
      this.outside.delete(f.recId);
      if (v.seeking) continue;
      const err = recT - v.currentTime; // > 0: the video is behind
      if (Math.abs(err) > HARD_SEEK_S) {
        v.currentTime = recT;
        v.playbackRate = 1;
      } else if (Math.abs(err) > IN_SYNC_S && !this.clock.paused) {
        v.playbackRate = 1 + Math.sign(err) * Math.min(MAX_RATE_DELTA, Math.abs(err) * 2);
      } else {
        v.playbackRate = 1;
      }
      if (this.clock.paused) {
        if (!v.paused) v.pause();
      } else if (v.paused) v.play();
    }
  }

  /** Move the clock and put every follower exactly on its frame. */
  seek(masterT: number): void {
    this.clock.currentTime = masterT;
    this.seekFollowers(masterT);
  }

  /** Followers only (the throttled part of a scrub); the clock moves separately. */
  seekFollowers(masterT: number): void {
    for (const f of this.followers) {
      const recT = toRecording(f.sync, masterT);
      if (recT < 0 || recT > f.duration) {
        this.outside.add(f.recId);
        if (!f.video.paused) f.video.pause();
        continue;
      }
      this.outside.delete(f.recId);
      f.video.currentTime = recT;
      f.video.playbackRate = 1;
    }
  }
}
