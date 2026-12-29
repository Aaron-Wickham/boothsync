import { contextLatency } from "./outputLatency";

/**
 * Stereo audition: master in the left ear, camera in the right, sample-aligned.
 *
 * The engine cuts both windows as short PCM WAVs (`GET .../audio`, same length, silence-padded so
 * sample 0 is the window start). They are decoded into AudioBuffers and started by two
 * AudioBufferSourceNodes at the same `ctx.currentTime + 0.05` into a ChannelMergerNode
 * (master -> input 0 = L, camera -> input 1 = R). Looping uses `source.loop` on equal-length
 * buffers, so both wrap on the same sample of the same clock. With no camera clip the master
 * plays in both ears.
 *
 * Kept behind this small interface because jsdom has no Web Audio; tests replace it.
 */
export interface AuditionSpec {
  /** URL of the master clip, or null (nothing to play). */
  masterUrl: string | null;
  /** URL of the camera clip, or null: master only, both ears. */
  cameraUrl: string | null;
  loop: boolean;
  /** What the clips are made from (settings, a file's place): they are cut again under the same URL when it changes. */
  version?: string;
  /** Both clips together in both ears (music and room sound), not one in each. */
  mix?: boolean;
}

export interface AuditionPlayer {
  /** Create and resume the AudioContext now. Call it synchronously inside the user's click or keydown. */
  prime(): void;
  /** Fetch and decode (cached by URL and `version`), then start both on one clock. Rejects when a clip can't load. */
  start(spec: AuditionSpec): Promise<void>;
  stop(): void;
  /** Seconds into the clip, or null when stopped. */
  position(): number | null;
  /** Seconds `position()` runs ahead of what is being heard (see lib/outputLatency.ts). */
  latency?(): number;
  /** A response header of the master clip last started (e.g. the export preview's `X-Window-Start`), or null. */
  header(name: string): string | null;
  /** Called when a non-looping play reaches the end. */
  onEnded(cb: () => void): void;
  /** Stop, drop decoded clips and close the audio context. */
  dispose(): void;
}

const LEAD_S = 0.05;
const MIX_GAIN = 0.6;
const CACHE_MAX = 6;

interface Clip {
  buffer: AudioBuffer;
  headers: Headers | null;
}

class BufferAudition implements AuditionPlayer {
  private ctx: AudioContext | null = null;
  private cache = new Map<string, Promise<Clip>>();
  private masterHeaders: Headers | null = null;
  private sources: AudioBufferSourceNode[] = [];
  private merger: AudioNode | null = null;
  private t0 = 0;
  private duration = 0;
  private looping = false;
  private ended: () => void = () => {};
  private gen = 0;

  private context(): AudioContext {
    this.ctx ??= new AudioContext();
    return this.ctx;
  }

  prime() {
    void this.context().resume();
  }

  private load(url: string, version = ""): Promise<Clip> {
    const key = `${version}\n${url}`;
    let p = this.cache.get(key);
    if (!p) {
      const ctx = this.context();
      p = fetch(url)
        .then(async (r) => {
          if (!r.ok) throw new Error(`clip ${r.status}`);
          const buffer = await ctx.decodeAudioData(await r.arrayBuffer());
          return { buffer, headers: r.headers ?? null };
        });
      p.catch(() => this.cache.delete(key));
      this.cache.set(key, p);
      while (this.cache.size > CACHE_MAX) this.cache.delete(this.cache.keys().next().value as string);
    }
    return p;
  }

  async start(spec: AuditionSpec): Promise<void> {
    this.stop();
    this.masterHeaders = null;
    const mine = ++this.gen;
    if (!spec.masterUrl) throw new Error("no master clip");
    const ctx = this.context();
    const [masterClip, cameraClip] = await Promise.all([this.load(spec.masterUrl, spec.version), spec.cameraUrl ? this.load(spec.cameraUrl, spec.version) : null]);
    if (mine !== this.gen) return;
    const master = masterClip.buffer;
    const camera = cameraClip?.buffer ?? null;
    await ctx.resume();
    if (mine !== this.gen) return;

    const make = (buf: AudioBuffer) => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = spec.loop;
      src.loopStart = 0;
      src.loopEnd = buf.duration;
      return src;
    };
    const m = make(master);
    const srcs = [m];
    let merger: AudioNode | null = null;
    if (camera && spec.mix) {
      // the music and the room, one sound: turned down together so the sum doesn't distort
      const both = ctx.createGain();
      both.gain.value = MIX_GAIN;
      both.connect(ctx.destination);
      const c = make(camera);
      m.connect(both);
      c.connect(both);
      srcs.push(c);
      merger = both;
    } else if (camera) {
      // master left, camera right: each folded to one channel by the merger's mono inputs
      merger = ctx.createChannelMerger(2);
      merger.connect(ctx.destination);
      m.connect(merger, 0, 0);
      const c = make(camera);
      c.connect(merger, 0, 1);
      srcs.push(c);
    } else {
      // one clip (the master, or a stereo preview such as Hear it): straight out, so a stereo WAV stays stereo
      // and a mono one plays in both ears
      m.connect(ctx.destination);
    }
    const when = ctx.currentTime + LEAD_S;
    for (const s of srcs) s.start(when);
    m.onended = () => {
      if (mine !== this.gen) return;
      this.sources = [];
      this.ended();
    };
    this.sources = srcs;
    this.merger = merger;
    this.t0 = when;
    this.duration = master.duration;
    this.looping = spec.loop;
    this.masterHeaders = masterClip.headers;
  }

  header(name: string): string | null {
    return this.masterHeaders?.get(name) ?? null;
  }

  position(): number | null {
    if (!this.ctx || !this.sources.length) return null;
    const t = Math.max(0, this.ctx.currentTime - this.t0);
    return this.looping && this.duration > 0 ? t % this.duration : Math.min(t, this.duration);
  }

  latency(): number {
    return contextLatency(this.ctx);
  }

  stop() {
    this.gen++;
    for (const s of this.sources) {
      s.onended = null;
      try {
        s.stop();
      } catch {
        /* never started */
      }
      s.disconnect();
    }
    this.sources = [];
    this.merger?.disconnect();
    this.merger = null;
  }

  onEnded(cb: () => void) {
    this.ended = cb;
  }

  dispose() {
    this.stop();
    this.cache.clear();
    void this.ctx?.close();
    this.ctx = null;
  }
}

export function createAuditionPlayer(): AuditionPlayer {
  return new BufferAudition();
}
