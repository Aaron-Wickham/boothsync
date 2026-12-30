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
  /** Calls back once, when the next picture is on screen. Absent where the browser can't tell: a landed seek counts then. */
  nextPicture?(done: () => void): void;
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

/** Beyond this the follower is somewhere else (a cut, a loop): it jumps at once. */
export const HARD_SEEK_S = 0.15;
/** Closer than this, over a while, is in time: well under a frame, and nobody hears it. */
export const IN_TIME_S = 0.02;
/** After a start or a jump: let it get going, then measure over this long. */
const REST_S = 0.12;
const MEASURE_S = 0.2;
/** Small jumps in a row before it waits, so a Mac that can't keep up doesn't jump all the time. */
const MAX_FIXES = 3;
const WAIT_S = 5;
/** The most a start is taken to run late. */
const MAX_LATE_S = 0.5;
/** While dragging: a picture that never came (a hidden video, a slow disk) holds the next one up this long at most. */
const PICTURE_WAIT_MS = 250;
/** While dragging, how often a camera that isn't on air moves along. */
const OFF_AIR_MS = 200;
/** A landed seek this close to the target counts as exact. */
const SEEK_TOLERANCE_S = 1e-3;
/** The longest a seek is aimed ahead, however slow the last ones were. */
export const MAX_SEEK_LEAD_S = 2;
/** An output latency beyond this is a wrong reading, not a device. */
const MAX_LATENCY_S = 1;

/** How one follower has been keeping time since it last started or jumped. */
interface Timing {
  /** when it got going (ms), null: not yet */
  from: number | null;
  sum: number;
  n: number;
  fixes: number;
  /** measured in time since: what it is off by later is the clocks parting, not a late start */
  settled: boolean;
}

/** What a drag last asked one follower for. */
interface Asked {
  at: number;
  t: number;
  /** its picture hasn't come yet */
  waiting: boolean;
}

/**
 * The master audio is the clock; every camera proxy follows it through its sync mapping.
 * Called on every animation frame while playing, and directly on seeks.
 *
 * A follower far off its frame jumps there (a hard seek). A seek takes time, and while it runs the
 * master plays on: a jump aimed at where the master was lands late by the time it took, which on a slow
 * proxy is far enough to jump again, for good (audit U27). So each follower's seeks are timed, and a
 * jump made while playing is aimed that far ahead: it lands where the master will be.
 *
 * The playback rate is never touched. Chromium loses about 13 ms at every rate change and drops frames around it,
 * so steering with it never arrived: measured on #014, the rate changed 16 times a second and 1 frame in 12 was
 * dropped. Instead a follower's distance is measured over a moment, and one more than IN_TIME_S off makes one small jump.
 * A video runs about 50 ms late after a jump made while playing: that is learned, and the next jump is aimed for it.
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
  /** Per follower: how late it runs once its seek has landed (s, learned), and its measuring under way. */
  private late = new Map<string, number>();
  private timing = new Map<string, Timing>();
  /** when its last jump of ours landed (ms) */
  private landedAt = new Map<string, number>();
  /** how far ahead that jump was aimed (s) */
  private aimed = new Map<string, number>();
  /** A drag under way: where it is, and what each follower was last asked for. */
  private scrubT: number | null = null;
  private asked = new Map<string, Asked>();
  private scrubTimer: ReturnType<typeof setTimeout> | null = null;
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
    for (const m of [this.seekTook, this.seekAt, this.late, this.timing, this.landedAt, this.aimed, this.asked]) for (const id of [...m.keys()]) if (!next.has(id)) m.delete(id);
    if (changed.length) this.place(changed, this.clock.currentTime);
  }

  /**
   * Which followers play while playing: the camera on air and the next cut's, a second ahead, so it has
   * found its frame by the time it is cut to. null: all of them. A seek or a stop still places every one.
   */
  setFocus(recIds: ReadonlySet<string> | null): void {
    this.focus = recIds;
  }

  /** How far ahead a jump of this follower is aimed (s): how long its seeks take and how late it runs after one. 0 until measured. */
  seekLead(recId: string): number {
    return Math.min(MAX_SEEK_LEAD_S, Math.max(0, (this.seekTook.get(recId) ?? 0) + (this.late.get(recId) ?? 0)));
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
    this.landedAt.set(recId, this.now());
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
      if (paused) {
        this.timing.delete(f.recId);
        if (Math.abs(err) > HARD_SEEK_S) v.currentTime = recT; // the frame itself
        continue;
      }
      const landed = this.landedAt.get(f.recId);
      const since = landed === undefined ? Infinity : (this.now() - landed) / 1000;
      if (since < REST_S + (err < 0 ? this.seekLead(f.recId) : 0)) {
        // just jumped, ahead on purpose: judged once it has got going, or it would jump again at once, for good
      } else if (Math.abs(err) > HARD_SEEK_S) {
        this.timing.delete(f.recId);
        if (since < 2 * REST_S) this.learnLate(f.recId, err); // its own jump landed this far off
        this.jump(f, recT);
      } else if (v.paused) {
        this.timing.delete(f.recId); // starting: from the frame it was stopped on, which is on time or nearly
      } else this.keepTime(f, recT, err);
      if (v.paused) v.play();
    }
  }

  /** Jump while playing, aimed where the master will be once the video runs again. */
  private jump(f: Follower, recT: number): void {
    const lead = this.seekLead(f.recId);
    f.video.currentTime = Math.min(f.duration, recT + lead);
    this.aimed.set(f.recId, lead);
    this.seekAt.set(f.recId, this.now());
  }

  /** A playing follower near its frame: measured over a moment, and moved in one small jump when it is out of time. */
  private keepTime(f: Follower, recT: number, err: number): void {
    const now = this.now();
    let k = this.timing.get(f.recId);
    if (!k) this.timing.set(f.recId, (k = { from: null, sum: 0, n: 0, fixes: 0, settled: false }));
    k.from ??= now;
    const since = (now - k.from) / 1000 - (k.fixes >= MAX_FIXES ? WAIT_S : 0);
    if (since < REST_S) return;
    k.sum += err;
    k.n += 1;
    if (since < REST_S + MEASURE_S) return;
    const mean = k.sum / k.n;
    k.from = null;
    k.sum = k.n = 0;
    if (Math.abs(mean) <= IN_TIME_S) {
      k.fixes = 0;
      k.settled = true;
      return;
    }
    k.fixes = k.fixes >= MAX_FIXES ? 1 : k.fixes + 1;
    if (!k.settled) this.learnLate(f.recId, mean);
    k.settled = false;
    this.jump(f, recT);
  }

  /** Its last jump landed `err` behind: what that should have been aimed at, less the seek itself. A plain start says nothing. */
  private learnLate(recId: string, err: number): void {
    const aimed = this.aimed.get(recId);
    if (aimed === undefined) return;
    const late = aimed + err - (this.seekTook.get(recId) ?? 0);
    this.late.set(recId, Math.min(MAX_LATE_S, Math.max(-MAX_LATE_S, late)));
  }

  /** Move the clock and put every follower exactly on its frame. */
  seek(masterT: number): void {
    this.clock.currentTime = masterT;
    this.seekFollowers(this.clock.currentTime);
  }

  /** Followers only; the clock moves separately. Ends a drag. */
  seekFollowers(masterT: number): void {
    this.endScrub();
    this.place(this.followers, masterT);
  }

  /**
   * One move of a drag. Each follower is asked for its next picture only once the last one is on screen, always for
   * where the drag is by then: asked sooner, the browser throws the unfinished one away and shows fewer. Program mode:
   * the cameras not on air move along a few times a second, so the one being watched has the decoder to itself.
   */
  scrub(masterT: number): void {
    this.scrubT = masterT;
    this.scrubStep();
  }

  /** The drag is over or called off: nothing more is asked for. */
  endScrub(): void {
    this.scrubT = null;
    this.asked.clear();
    if (this.scrubTimer) clearTimeout(this.scrubTimer);
    this.scrubTimer = null;
  }

  private scrubStep(): void {
    const t = this.scrubT;
    if (t === null) return;
    const now = this.now();
    let again = Infinity; // ms until something held up is due
    for (const f of this.followers) {
      const last = this.asked.get(f.recId);
      const recT = toRecording(f.sync, t);
      if (last && Math.abs(last.t - recT) < SEEK_TOLERANCE_S) continue; // there already, or on its way
      const offAir = this.focus !== null && !this.focus.has(f.recId);
      const hold = !last ? 0 : Math.max(last.waiting ? last.at + PICTURE_WAIT_MS - now : 0, offAir ? last.at + OFF_AIR_MS - now : 0);
      if (hold > 0) {
        again = Math.min(again, hold);
        continue;
      }
      this.place([f], t);
      if (this.outside.has(f.recId)) {
        this.asked.delete(f.recId);
        continue;
      }
      const ask: Asked = { at: now, t: recT, waiting: true };
      this.asked.set(f.recId, ask);
      again = Math.min(again, PICTURE_WAIT_MS);
      f.video.nextPicture?.(() => this.pictureShown(f.recId, ask));
    }
    if (this.scrubTimer) clearTimeout(this.scrubTimer);
    this.scrubTimer = Number.isFinite(again) ? setTimeout(() => this.scrubStep(), Math.max(1, again)) : null;
  }

  private pictureShown(recId: string, ask: Asked | undefined): void {
    if (!ask || this.asked.get(recId) !== ask) return; // a later one was asked for, or the drag is over
    ask.waiting = false;
    this.scrubStep();
  }

  /**
   * A follower finished a seek. While the master is paused, the tile must show exactly
   * toRecording(sync, masterT): re-assert the pause, and the target once if the seek landed elsewhere.
   */
  onSeeked(recId: string): void {
    if (!this.clock.paused) return;
    const f = this.followers.find((x) => x.recId === recId);
    if (!f) return;
    if (this.scrubT !== null) {
      // dragging: the drag asks for the next frame itself
      if (!f.video.nextPicture) this.pictureShown(recId, this.asked.get(recId));
      return;
    }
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
      this.timing.delete(f.recId);
      this.landedAt.delete(f.recId);
      this.aimed.delete(f.recId);
      const recT = toRecording(f.sync, shownT);
      if (recT < 0 || recT > f.duration) {
        this.outside.add(f.recId);
        if (!f.video.paused) f.video.pause();
        continue;
      }
      this.outside.delete(f.recId);
      if (paused && !f.video.paused) f.video.pause();
      f.video.currentTime = recT;
    }
  }
}
