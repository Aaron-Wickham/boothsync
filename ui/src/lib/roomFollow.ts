import type { SyncResult } from "../api/types";
import type { FollowerVideo } from "./playback";
import { toRecording } from "./syncMap";

/** Further off than this it jumps; nearer it is eased in. */
export const JUMP_S = 0.12;
/** Close enough that two sounds are heard as one. */
const CLOSE_S = 0.002;
/** Each reading's share of the running average: a media element's clock moves in steps of several ms. */
const SHARE = 0.06;
const SETTLE = 20;
const MAX_RATE_DELTA = 0.05;
/** Share of the distance taken out per second. */
const GAIN = 1.5;
const MAX_LEAD_S = 1;

/**
 * Holds one sound element to the music, for hearing them together. The pictures' controller (lib/playback.ts)
 * lets a camera be a frame off; two sounds 20 ms apart are an echo. So the distance is averaged over many
 * frames and taken out with a change of speed too small to hear.
 */
export class RoomFollower {
  private avg = 0;
  private n = 0;
  private jumped = false;
  private lead = 0;

  constructor(
    private readonly el: FollowerVideo,
    private readonly sync: SyncResult,
    private readonly duration: number,
  ) {}

  /** Once a frame while playing, and on a stop. */
  tick(masterT: number, paused: boolean): void {
    const { el } = this;
    const at = toRecording(this.sync, masterT);
    if (paused || at < 0 || at > this.duration) {
      if (!el.paused) el.pause();
      this.jumped = false;
      return;
    }
    if (el.seeking) return;
    if (el.paused) {
      this.jump(at);
      el.play();
      return;
    }
    const err = at - el.currentTime;
    if (this.jumped) {
      // how far behind it landed is how far ahead to aim the next one
      if (Math.abs(err) < MAX_LEAD_S) this.lead = Math.min(MAX_LEAD_S, Math.max(0, this.lead + err));
      this.jumped = false;
    }
    if (Math.abs(err) > JUMP_S) {
      this.jump(at);
      return;
    }
    this.n += 1;
    this.avg += (err - this.avg) * Math.max(SHARE, 1 / this.n);
    const rate = this.n < SETTLE || Math.abs(this.avg) < CLOSE_S ? 1 : 1 + Math.max(-MAX_RATE_DELTA, Math.min(MAX_RATE_DELTA, this.avg * GAIN));
    if (el.playbackRate !== rate) el.playbackRate = rate;
  }

  private jump(at: number) {
    this.el.currentTime = Math.min(this.duration, at + this.lead);
    this.jumped = true;
    this.avg = 0;
    this.n = 0;
    if (this.el.playbackRate !== 1) this.el.playbackRate = 1;
  }
}
