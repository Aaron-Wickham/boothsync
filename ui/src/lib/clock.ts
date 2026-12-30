import type { Clock } from "./playback";
import type { View } from "./timeline";

/** The part of the master <audio> the clock drives (a plain object in tests). */
export interface AudioLike {
  currentTime: number;
  paused: boolean;
  ended?: boolean;
  /** The file's real length once known (NaN before). Wins over the project metadata. */
  duration?: number;
  /** May return the element's play() promise: a rejection stops the clock (see onPlayError). */
  play(): void | Promise<void>;
  pause(): void;
}

interface Options {
  masterDuration: number;
  /** Playhead range: the master plus camera pre-roll and tail. */
  extent: View;
  /** Wall clock, ms. */
  now?: () => number;
  /** One frame, s: a hand-over this close to where the audio is parked plays without seeking. */
  frameS?: number;
  /**
   * Seconds the audio's time runs ahead of what is heard (see lib/outputLatency.ts), asked for on every
   * frame while the audio is the clock. Leave it out for a plain <audio> element.
   */
  latency?: () => number;
}

const DEFAULT_FRAME_S = 1 / 30;

/**
 * The timeline clock. Inside the master it IS the master audio (the audio plays and the cameras
 * follow it). Before master 0 and after its end, where cameras still have footage, a silent
 * virtual clock driven by the wall clock takes over, and hands back to the audio when the
 * playhead re-enters the master. `update()` runs on every animation frame while playing.
 *
 * While the audio is starting (play() called, no `playing` event yet) the clock reports itself
 * paused (`stalled`), so followers are held instead of running ahead and then hard-seeking.
 */
export class MasterClock implements Clock {
  private audio: AudioLike | null;
  private metaDuration: number;
  private extent: View;
  private readonly now: () => number;
  private readonly frameS: number;
  private isRunning = false;
  private stalled = false;
  /** Bumped by every audio play(): a promise from an earlier one is superseded. */
  private playToken = 0;
  private mode: "audio" | "virtual" = "virtual";
  /** Virtual time at `since` (ms). */
  private base = 0;
  private since = 0;
  /** Where a drag has the stopped clock, the audio left where it was (null: no drag). */
  private dragged: number | null = null;
  /** Called when the audio refuses to play: the clock has stopped; say why. */
  onPlayError: (() => void) | null = null;
  private latency: (() => number) | null;

  constructor(audio: AudioLike | null, opts: Options) {
    this.audio = audio;
    this.metaDuration = opts.masterDuration;
    this.extent = opts.extent;
    this.now = opts.now ?? (() => performance.now());
    this.frameS = opts.frameS ?? DEFAULT_FRAME_S;
    this.latency = opts.latency ?? null;
    this.mode = audio && this.inMaster(0) ? "audio" : "virtual";
  }

  /** The master's end: the audio's real duration once known, else the project metadata. */
  private get duration(): number {
    const d = this.audio?.duration;
    return d !== undefined && Number.isFinite(d) && d > 0 ? d : this.metaDuration;
  }

  setAudio(audio: AudioLike | null): void {
    if (audio === this.audio) return;
    const t = this.currentTime;
    this.audio = audio;
    this.moveTo(t);
  }

  /** New bounds. Unchanged values (a re-render) do nothing; otherwise only a playhead now out of place moves. */
  setBounds(masterDuration: number, extent: View): void {
    if (masterDuration === this.metaDuration && extent.start === this.extent.start && extent.end === this.extent.end) return;
    const t = this.currentTime;
    this.metaDuration = masterDuration;
    this.extent = extent;
    const clamped = this.clamp(t);
    const rightMode = (this.mode === "audio") === (!!this.audio && this.inMaster(clamped));
    if (clamped !== t || !rightMode) this.moveTo(clamped);
  }

  get running(): boolean {
    return this.isRunning;
  }

  /** Where the output latency is read from (null: none). */
  setLatencySource(latency: (() => number) | null): void {
    this.latency = latency;
  }

  /**
   * Seconds the clock's time runs ahead of what is heard: the source's reading while the audio is the
   * clock, 0 on the silent virtual clock (nothing is heard there) and when no source is set.
   */
  get outputLatency(): number {
    if (this.mode !== "audio" || !this.latency) return 0;
    const s = this.latency();
    return Number.isFinite(s) && s > 0 ? s : 0;
  }

  /** True when stopped, and while the audio is still starting (followers hold). */
  get paused(): boolean {
    return !this.isRunning || this.stalled;
  }

  get currentTime(): number {
    if (this.dragged !== null) return this.dragged;
    if (this.mode === "audio" && this.audio) return this.audio.currentTime;
    return this.isRunning ? this.clamp(this.base + (this.now() - this.since) / 1000) : this.base;
  }

  set currentTime(v: number) {
    this.moveTo(this.clamp(v));
  }

  /**
   * One move of a drag, while stopped: the time moves and the audio doesn't. Seeking the music file on every move
   * took the disk from the pictures (13 a second instead of 24 on #014), and nobody hears it. Setting `currentTime`
   * or playing puts the audio there.
   */
  dragTo(t: number): void {
    if (this.isRunning) this.moveTo(this.clamp(t));
    else this.dragged = this.clamp(t);
  }

  play(): void {
    if (this.isRunning) return;
    if (this.dragged !== null) this.moveTo(this.dragged);
    this.isRunning = true;
    if (this.mode === "audio" && this.audio) this.startAudio();
    else this.since = this.now();
  }

  pause(): void {
    if (!this.isRunning) return;
    const t = this.currentTime;
    this.isRunning = false;
    this.stalled = false;
    if (this.mode === "virtual") this.base = t;
    this.audio?.pause(); // idempotent; also stops a play() still pending
  }

  /** The audio's `playing` event: it is really moving now. */
  onAudioPlaying(): void {
    this.stalled = false;
  }

  /** Per frame while playing: hand over between audio and virtual time, stop at the extent's end. */
  update(): void {
    if (!this.isRunning) return;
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
    if (!this.isRunning || this.mode !== "audio" || !this.audio || !this.audio.paused) return false;
    if (this.audio.ended || this.audio.currentTime >= this.duration) return false;
    this.isRunning = false;
    this.stalled = false;
    return true;
  }

  private inMaster(t: number): boolean {
    return t >= 0 && t < this.duration;
  }

  private clamp(t: number): number {
    return Math.min(this.extent.end, Math.max(this.extent.start, t));
  }

  private moveTo(t: number): void {
    this.dragged = null;
    if (this.audio && this.inMaster(t)) this.toAudio(t);
    else this.toVirtual(t);
  }

  private toAudio(t: number): void {
    const a = this.audio!;
    this.mode = "audio";
    // within a frame of where it is parked (the usual hand-over at 0): play from there, no seek
    if (!this.isRunning || Math.abs(a.currentTime - t) >= this.frameS) a.currentTime = t;
    if (this.isRunning && a.paused) this.startAudio();
  }

  private startAudio(): void {
    const a = this.audio!;
    const token = ++this.playToken; // only the latest play() may change the clock
    this.stalled = true;
    const p = a.play();
    const current = () => token === this.playToken && this.audio === a && this.mode === "audio" && this.isRunning;
    if (p && typeof p.then === "function")
      p.then(
        () => {
          // it is moving now, even if no `playing` event follows (already playing, media keys)
          if (current()) this.stalled = false;
        },
        (e: unknown) => {
          // AbortError: a pause() or a new source interrupted it; that pause is handled where it happens
          if (!current() || (e as { name?: unknown } | null)?.name === "AbortError") return;
          // never left frozen in audio mode: stop, and let the screen say why
          this.isRunning = false;
          this.stalled = false;
          this.onPlayError?.();
        },
      );
  }

  private toVirtual(t: number): void {
    this.mode = "virtual";
    this.stalled = false;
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
