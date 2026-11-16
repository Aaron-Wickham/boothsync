import type { Clock } from "./playback";
import type { View } from "./timeline";

/** The part of the master <audio> the clock drives (a plain object in tests). */
export interface AudioLike {
  currentTime: number;
  paused: boolean;
  ended?: boolean;
  play(): void;
  pause(): void;
}

interface Options {
  masterDuration: number;
  /** Playhead range: the master plus camera pre-roll and tail. */
  extent: View;
  /** Wall clock, ms. */
  now?: () => number;
}

/**
 * The timeline clock. Inside the master it IS the master audio (the audio plays and the cameras
 * follow it). Before master 0 and after its end, where cameras still have footage, a silent
 * virtual clock driven by the wall clock takes over, and hands back to the audio when the
 * playhead re-enters the master. `update()` runs on every animation frame while playing.
 */
export class MasterClock implements Clock {
  private audio: AudioLike | null;
  private duration: number;
  private extent: View;
  private readonly now: () => number;
  private running = false;
  private mode: "audio" | "virtual" = "virtual";
  /** Virtual time at `since` (ms). */
  private base = 0;
  private since = 0;

  constructor(audio: AudioLike | null, opts: Options) {
    this.audio = audio;
    this.duration = opts.masterDuration;
    this.extent = opts.extent;
    this.now = opts.now ?? (() => performance.now());
    this.mode = audio && this.inMaster(0) ? "audio" : "virtual";
  }

  setAudio(audio: AudioLike | null): void {
    const t = this.currentTime;
    this.audio = audio;
    this.moveTo(t);
  }

  setBounds(masterDuration: number, extent: View): void {
    const t = this.currentTime;
    this.duration = masterDuration;
    this.extent = extent;
    this.moveTo(this.clamp(t));
  }

  get paused(): boolean {
    return !this.running;
  }

  get currentTime(): number {
    if (this.mode === "audio" && this.audio) return this.audio.currentTime;
    return this.running ? this.clamp(this.base + (this.now() - this.since) / 1000) : this.base;
  }

  set currentTime(v: number) {
    this.moveTo(this.clamp(v));
  }

  play(): void {
    if (this.running) return;
    this.running = true;
    if (this.mode === "audio" && this.audio) this.audio.play();
    else this.since = this.now();
  }

  pause(): void {
    if (!this.running) return;
    const t = this.currentTime;
    this.running = false;
    if (this.mode === "virtual") this.base = t;
    this.audio?.pause(); // idempotent; also stops a play() still pending
  }

  /** Per frame while playing: hand over between audio and virtual time, stop at the extent's end. */
  update(): void {
    if (!this.running) return;
    const t = this.currentTime;
    if (this.mode === "virtual" && this.audio && this.inMaster(t)) {
      this.toAudio(t);
    } else if (this.mode === "audio" && this.audio && (this.audio.ended || this.audio.currentTime >= this.duration)) {
      this.toVirtual(this.duration);
    }
    if (this.currentTime >= this.extent.end) {
      this.pause();
      this.toVirtual(this.extent.end);
    }
  }

  /** The audio paused by itself (an error, a media key) while it was the clock: true when the clock stopped with it. */
  externalPause(): boolean {
    if (!this.running || this.mode !== "audio" || !this.audio || !this.audio.paused) return false;
    if (this.audio.ended || this.audio.currentTime >= this.duration) return false;
    this.running = false;
    return true;
  }

  private inMaster(t: number): boolean {
    return t >= 0 && t < this.duration;
  }

  private clamp(t: number): number {
    return Math.min(this.extent.end, Math.max(this.extent.start, t));
  }

  private moveTo(t: number): void {
    if (this.audio && this.inMaster(t)) this.toAudio(t);
    else this.toVirtual(t);
  }

  private toAudio(t: number): void {
    const a = this.audio!;
    this.mode = "audio";
    a.currentTime = t;
    if (this.running && a.paused) a.play();
  }

  private toVirtual(t: number): void {
    this.mode = "virtual";
    this.base = t;
    this.since = this.now();
    if (this.audio) {
      this.audio.pause();
      // parked at the nearer end, ready for the hand-over back
      const parked = Math.min(this.duration, Math.max(0, t));
      if (this.audio.currentTime !== parked) this.audio.currentTime = parked;
    }
  }
}
