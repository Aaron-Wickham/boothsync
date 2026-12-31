/**
 * A recording's own files played as one, until its preview is made. A camera splits a long recording into chapters,
 * so there are two players: one shows, and the other gets the next chapter ready before it is needed. To the playback
 * controller it is one video on recording time (lib/playback FollowerVideo).
 */
import type { Recording } from "../api/types";
import type { FollowerVideo } from "./playback";

export interface Chapter {
  src: string;
  /** recording time it begins at, seconds */
  start: number;
  duration: number;
}

/** what Chromium can decode; anything else waits for its preview */
const PLAYABLE = new Set(["h264", "hevc"]);

/** a container Chromium opens (MXF isn't one), holding whole frames; a 360 file waits for its preview, or every angle would play it again */
const opens = (path: string, m: Recording["media"][number]) => !path.toLowerCase().endsWith(".mxf") && !m.interlaced && !m.sphere;

/** The recording can be watched from its own files. */
export const playsOriginal = (r: Pick<Recording, "files" | "media" | "offline">): boolean =>
  !r.offline && r.files.length > 0 && r.files.length === r.media.length && r.media.every((m, i) => m.duration_s > 0 && opens(r.files[i], m) && PLAYABLE.has(m.video_codec ?? ""));

export function chaptersOf(rec: Pick<Recording, "media">, url: (n: number) => string): Chapter[] {
  let start = 0;
  return rec.media.map((m, n) => {
    const c = { src: url(n), start, duration: m.duration_s };
    start += m.duration_s;
    return c;
  });
}

/** Which chapter holds recording time `t`; the last one also what runs past the end. */
export function chapterAt(chapters: Chapter[], t: number): number {
  const i = chapters.findIndex((c) => t < c.start + c.duration);
  return i < 0 ? chapters.length - 1 : i;
}

/** The recording's time a picture of it is from: a chapter's own clock starts at 0. `t`: its frame's, where the browser says. */
export const recordingTime = (video: HTMLVideoElement, t = video.currentTime) => Number(video.dataset.from ?? 0) + t;

/** the next chapter is made ready this long before it is needed (s) */
const AHEAD_S = 10;

export class OriginalPlayer implements FollowerVideo {
  private readonly loaded: [number | null, number | null] = [null, null];
  private shown: 0 | 1 = 0;
  private playing = false;
  private rate = 1;
  /** asked for before the file could be read: what `currentTime` answers until then */
  private wanted: number | null = null;

  constructor(
    private readonly chapters: Chapter[],
    private readonly els: [HTMLVideoElement, HTMLVideoElement],
    /** the other player shows now */
    private readonly onShow: (i: 0 | 1) => void = () => {},
  ) {}

  private get el(): HTMLVideoElement {
    return this.els[this.shown];
  }

  get currentTime(): number {
    if (this.wanted !== null) return this.wanted;
    const n = this.loaded[this.shown];
    return n === null ? 0 : this.chapters[n].start + this.el.currentTime;
  }

  set currentTime(t: number) {
    const n = chapterAt(this.chapters, t);
    if (this.loaded[this.shown] !== n) this.show(this.loaded[this.other] === n ? this.other : this.load(this.other, n));
    const c = this.chapters[n];
    if (this.el.readyState < 1) this.wanted = t;
    // never past the last frame: that would end the file and start the next
    this.el.currentTime = Math.min(Math.max(0, t - c.start), Math.max(0, c.duration - 0.05));
  }

  private get other(): 0 | 1 {
    return this.shown === 0 ? 1 : 0;
  }

  private load(i: 0 | 1, n: number): 0 | 1 {
    this.loaded[i] = n;
    this.els[i].src = this.chapters[n].src;
    this.els[i].dataset.from = String(this.chapters[n].start);
    return i;
  }

  private show(i: 0 | 1): void {
    if (i === this.shown) return;
    this.el.pause();
    this.shown = i;
    this.wanted = null;
    this.el.playbackRate = this.rate;
    this.onShow(i);
    if (this.playing) this.start();
  }

  private start(): void {
    void this.el.play()?.catch(() => {});
  }

  get playbackRate(): number {
    return this.rate;
  }

  set playbackRate(v: number) {
    this.rate = v;
    this.el.playbackRate = v;
  }

  /** What was asked for: between two chapters neither player runs, and the controller must not take that for a stop. */
  get paused(): boolean {
    return !this.playing;
  }

  get seeking(): boolean {
    return this.wanted !== null || this.el.seeking;
  }

  play(): void {
    this.playing = true;
    this.start();
  }

  pause(): void {
    this.playing = false;
    this.el.pause();
  }

  // ---- the two players' own events ----

  /** A file's length and size are known: a time asked for before that has been taken. */
  metadata(i: 0 | 1): void {
    if (i !== this.shown) return;
    this.wanted = null;
    this.el.playbackRate = this.rate; // a new file starts at 1
  }

  /** Time moved on: get the next chapter ready. */
  moved(i: 0 | 1): void {
    const n = this.loaded[this.shown];
    if (i !== this.shown || n === null || n + 1 >= this.chapters.length || this.loaded[this.other] === n + 1) return;
    if (this.chapters[n].duration - this.el.currentTime < AHEAD_S) this.load(this.other, n + 1);
  }

  /** A chapter ran out: the next carries on. */
  ended(i: 0 | 1): void {
    const n = this.loaded[this.shown];
    if (i !== this.shown || n === null || n + 1 >= this.chapters.length) return;
    if (this.loaded[this.other] !== n + 1) this.load(this.other, n + 1);
    this.show(this.other);
  }

  /** Read the files again after a failure. */
  again(): void {
    const t = this.currentTime;
    this.loaded[0] = this.loaded[1] = null;
    this.currentTime = t;
  }
}
