/**
 * The picture in Sync's check, playing along with a few seconds of music that go round and round.
 *
 * One frame early or late is what the DJ is judging here, so the picture has to sit closer than the timeline's
 * followers do (`PlaybackController` steers with the playback rate, and every rate change costs Chromium tens of
 * milliseconds). This one never touches the rate: over a few seconds the two clocks don't part. It jumps to the
 * frame, measures how far off it landed, and aims the next jump that much further ahead. After the first
 * second it lands on the frame each time round.
 */
export interface PictureVideo {
  currentTime: number;
  readonly paused: boolean;
  readonly seeking: boolean;
  play(): Promise<void> | void;
}

/** Further off than this is a new place (the start, the loop going round), not an error. */
const JUMP_S = 0.15;
/** Closer than this can't be seen. */
export const CLOSE_S = 0.012;
/** After a jump: let it get going, then measure over this long. */
const REST_S = 0.12;
const MEASURE_S = 0.2;
/** Fine corrections per place, so a slow Mac never ends up jumping all the time. */
const MAX_FIX = 3;
const MAX_LEAD_S = 1;

export class PictureFollower {
  /** How far ahead a jump is aimed, learned. */
  lead = 0;
  private landedAt: number | null = null;
  private errs: number[] = [];
  private fixes = 0;
  private done = false;

  constructor(private readonly video: PictureVideo) {}

  /** A move changed where the picture belongs: measure again. */
  moved(): void {
    this.fixes = 0;
    this.done = false;
    this.landedAt = null;
    this.errs = [];
  }

  /** Once per frame: `want` is the recording time being heard now, `now` seconds on any steady clock, `end` the recording's length. */
  tick(want: number, now: number, end: number): void {
    const v = this.video;
    if (want < 0 || want > end || v.seeking) return;
    if (v.paused) void Promise.resolve(v.play()).catch(() => {});
    const err = want - v.currentTime;
    if (Math.abs(err) > JUMP_S) {
      this.moved();
      this.jump(want, end);
      return;
    }
    if (this.done) return;
    this.landedAt ??= now;
    const since = now - this.landedAt;
    if (since < REST_S) return;
    this.errs.push(err);
    if (since < REST_S + MEASURE_S) return;
    const mean = this.errs.reduce((a, b) => a + b, 0) / this.errs.length;
    this.lead = Math.min(MAX_LEAD_S, Math.max(0, this.lead + mean));
    if (Math.abs(mean) <= CLOSE_S || this.fixes >= MAX_FIX) {
      this.done = true;
      return;
    }
    this.fixes += 1;
    this.landedAt = null;
    this.errs = [];
    this.jump(want, end);
  }

  private jump(want: number, end: number): void {
    this.video.currentTime = Math.min(end, want + this.lead);
  }
}
