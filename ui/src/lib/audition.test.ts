// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAuditionPlayer } from "./audition";

/** A minimal Web Audio stand-in: records what is created, connected and scheduled. */
class FakeNode {
  connections: [unknown, number, number][] = [];
  connect(dest: unknown, out = 0, input = 0) {
    this.connections.push([dest, out, input]);
  }
  disconnect() {
    this.connections = [];
  }
}
class FakeSource extends FakeNode {
  buffer: { duration: number } | null = null;
  loop = false;
  loopStart = -1;
  loopEnd = -1;
  startedAt: number | null = null;
  onended: (() => void) | null = null;
  start(when: number) {
    this.startedAt = when;
  }
  stop() {}
}
let created: FakeContext[] = [];
class FakeContext {
  currentTime = 12.5;
  state = "suspended";
  destination = {};
  sources: FakeSource[] = [];
  mergers: FakeNode[] = [];
  resume = vi.fn(async () => {
    this.state = "running";
  });
  close = vi.fn(async () => {});
  constructor() {
    created.push(this);
  }
  createChannelMerger() {
    const m = new FakeNode();
    this.mergers.push(m);
    return m;
  }
  createBufferSource() {
    const s = new FakeSource();
    this.sources.push(s);
    return s;
  }
  decodeAudioData = vi.fn(async (b: ArrayBuffer) => ({ duration: b.byteLength / 1000 }));
}

beforeEach(() => {
  created = [];
  vi.stubGlobal("AudioContext", FakeContext);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(url.includes("master") ? 4000 : 4000) })),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("audition player", () => {
  it("prime creates and resumes the context synchronously, inside the user gesture", () => {
    const p = createAuditionPlayer();
    p.prime();
    expect(created).toHaveLength(1);
    expect(created[0].resume).toHaveBeenCalledTimes(1);
  });

  it("starts master (L) and camera (R) on the same clock time, looping on the whole clip", async () => {
    const p = createAuditionPlayer();
    p.prime();
    await p.start({ masterUrl: "/audio?source=master", cameraUrl: "/audio?source=r1", loop: true });
    const ctx = created[0];
    const [m, c] = ctx.sources;
    expect(m.startedAt).toBe(12.55);
    expect(c.startedAt).toBe(m.startedAt);
    const merger = ctx.mergers[0];
    expect(m.connections).toEqual([[merger, 0, 0]]);
    expect(c.connections).toEqual([[merger, 0, 1]]);
    expect([m.loop, m.loopStart, m.loopEnd]).toEqual([true, 0, 4]);
    expect([c.loop, c.loopStart, c.loopEnd]).toEqual([true, 0, 4]);
  });

  it("plays one clip straight to the output, so a stereo preview (Hear it) keeps both channels", async () => {
    const p = createAuditionPlayer();
    await p.start({ masterUrl: "/export/preview?which=crowd", cameraUrl: null, loop: false });
    const ctx = created[0];
    expect(ctx.sources).toHaveLength(1);
    // no merger: its one-channel inputs would fold a stereo WAV to mono
    expect(ctx.mergers).toHaveLength(0);
    expect(ctx.sources[0].connections).toEqual([[ctx.destination, 0, 0]]);
  });

  it("keeps the master clip's response headers (the export preview's X-Window-Start), cached clips too", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => ({
        ok: true,
        headers: new Headers(url.includes("intro") ? { "X-Window-Start": "-14.600000" } : {}),
        arrayBuffer: async () => new ArrayBuffer(4000),
      })),
    );
    const p = createAuditionPlayer();
    expect(p.header("X-Window-Start")).toBeNull();
    await p.start({ masterUrl: "/export/preview?which=intro", cameraUrl: null, loop: false });
    expect(p.header("X-Window-Start")).toBe("-14.600000");
    await p.start({ masterUrl: "/audio?source=master", cameraUrl: null, loop: false });
    expect(p.header("X-Window-Start")).toBeNull();
    await p.start({ masterUrl: "/export/preview?which=intro", cameraUrl: null, loop: false });
    expect(p.header("X-Window-Start")).toBe("-14.600000");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("a clip made from something else since is fetched again under the same address; one that isn't is kept", async () => {
    let size = 4000;
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(size) })));
    const p = createAuditionPlayer();
    const lengths = () => created[0].sources.map((s) => s.buffer!.duration);
    const hear = (version: string) => p.start({ masterUrl: "/export/preview?which=crowd", cameraUrl: null, loop: false, version });
    await hear("low");
    size = 5000; // the level changed: the engine mixes another clip
    await hear("low");
    await hear("high");
    expect(lengths()).toEqual([4, 4, 5]);
  });

  it("dispose closes the context", async () => {
    const p = createAuditionPlayer();
    await p.start({ masterUrl: "/audio?source=master", cameraUrl: null, loop: true });
    p.dispose();
    expect(created[0].close).toHaveBeenCalled();
    expect(p.position()).toBeNull();
  });
});
