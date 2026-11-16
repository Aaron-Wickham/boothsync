/**
 * Stereo audition: master in the left ear, camera (proxy audio) in the right, through a Web Audio
 * ChannelMergerNode. Both sources are media elements (MediaElementSource) streamed with HTTP Range
 * by the engine, so nothing larger than the window is decoded up front.
 *
 * Kept behind this small interface because jsdom has no Web Audio: screens take the player from
 * `createAuditionPlayer` and tests replace it.
 */
export interface AuditionSpec {
  /** null: nothing in the left ear (master offline or unset). */
  masterUrl: string | null;
  /** null: nothing in the right ear (no proxy, or no camera audio). */
  cameraUrl: string | null;
  /** Window start in master time. */
  masterStart: number;
  /** The same instant in the camera's own (recording) time; negative when the camera starts later. */
  cameraStart: number;
  /** Window length, seconds. */
  duration: number;
  loop: boolean;
}

export interface AuditionPlayer {
  /** Seek both, then start them together. Rejects when neither source can play. */
  start(spec: AuditionSpec): Promise<void>;
  stop(): void;
  /** Seconds into the window, or null when stopped. */
  position(): number | null;
  /** Called once when a non-looping play reaches the end of the window, or playback fails. */
  onEnded(cb: () => void): void;
  dispose(): void;
}

function seek(el: HTMLMediaElement, t: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => {
      el.removeEventListener("seeked", done);
      el.removeEventListener("error", fail);
      resolve();
    };
    const fail = () => {
      el.removeEventListener("seeked", done);
      el.removeEventListener("error", fail);
      reject(new Error("media error"));
    };
    el.addEventListener("seeked", done);
    el.addEventListener("error", fail);
    el.currentTime = Math.max(0, t);
  });
}

class WebAudioAudition implements AuditionPlayer {
  private ctx: AudioContext | null = null;
  private master: HTMLAudioElement | null = null;
  private camera: HTMLVideoElement | null = null;
  private spec: AuditionSpec | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private camDelay: ReturnType<typeof setTimeout> | null = null;
  private startedAt = 0;
  private ended: () => void = () => {};
  private gen = 0;

  private ensureGraph(spec: AuditionSpec) {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      const merger = this.ctx.createChannelMerger(2);
      merger.connect(this.ctx.destination);
      // Each merger input is mono: a stereo source is downmixed into its ear.
      this.master = new Audio();
      this.master.preload = "auto";
      this.ctx.createMediaElementSource(this.master).connect(merger, 0, 0);
      this.camera = document.createElement("video");
      this.camera.preload = "auto";
      this.ctx.createMediaElementSource(this.camera).connect(merger, 0, 1);
    }
    if (this.master && spec.masterUrl && !this.master.src.endsWith(spec.masterUrl)) this.master.src = spec.masterUrl;
    if (this.camera && spec.cameraUrl && !this.camera.src.endsWith(spec.cameraUrl)) this.camera.src = spec.cameraUrl;
  }

  async start(spec: AuditionSpec): Promise<void> {
    this.stop();
    const mine = ++this.gen;
    this.spec = spec;
    this.ensureGraph(spec);
    await this.ctx!.resume();
    await this.cue(mine);
    if (mine !== this.gen) return;
    this.timer = setInterval(() => void this.tick(mine), 20);
  }

  /** Seek both to the window start and start them on the same tick. */
  private async cue(mine: number) {
    const spec = this.spec!;
    const m = spec.masterUrl ? this.master : null;
    const c = spec.cameraUrl ? this.camera : null;
    const camLead = Math.max(0, -spec.cameraStart);
    await Promise.all([m && seek(m, spec.masterStart), c && seek(c, spec.cameraStart)]);
    if (mine !== this.gen) return;
    this.startedAt = performance.now();
    const plays: Promise<void>[] = [];
    if (m) plays.push(m.play());
    if (c) {
      if (camLead > 0) this.camDelay = setTimeout(() => void c.play(), camLead * 1000);
      else plays.push(c.play());
    }
    await Promise.all(plays);
  }

  private async tick(mine: number) {
    const spec = this.spec;
    if (!spec || mine !== this.gen) return;
    if ((this.position() ?? 0) < spec.duration) return;
    if (!spec.loop) {
      this.stop();
      this.ended();
      return;
    }
    this.pauseAll();
    try {
      await this.cue(mine);
    } catch {
      this.stop();
      this.ended();
    }
  }

  position(): number | null {
    if (!this.spec || this.timer === null) return null;
    if (this.spec.masterUrl && this.master) return this.master.currentTime - this.spec.masterStart;
    return (performance.now() - this.startedAt) / 1000;
  }

  private pauseAll() {
    if (this.camDelay) clearTimeout(this.camDelay);
    this.camDelay = null;
    this.master?.pause();
    this.camera?.pause();
  }

  stop() {
    this.gen++;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.pauseAll();
  }

  onEnded(cb: () => void) {
    this.ended = cb;
  }

  dispose() {
    this.stop();
    void this.ctx?.close();
    this.ctx = null;
  }
}

export function createAuditionPlayer(): AuditionPlayer {
  return new WebAudioAudition();
}
