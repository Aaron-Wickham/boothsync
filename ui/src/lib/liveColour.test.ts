import { wayAt, whereOf } from "./areas";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ColourSettings, Shot } from "../api/types";
import { AS_IS, canvasSize, colourAt, colourName, colourTrouble, colourVideo, keptTables, liveColours, loadCube, parseCube, placeColours, retryColours } from "./liveColour";

afterEach(() => void vi.unstubAllGlobals());

describe("live color", () => {
  it("keeps a table under its name, and never one the engine says isn't that color", async () => {
    const answer = (kept: string) => vi.fn(async () => new Response(new Uint8Array([2, ...new Array(83).fill(0)]), { headers: { "Cache-Control": kept } }));
    for (const [kept, asked] of [["private, max-age=31536000, immutable", 1], ["no-store", 2]] as const) {
      const fetch = answer(kept);
      vi.stubGlobal("fetch", fetch);
      await loadCube(`/cube/r?v=${asked}`);
      await loadCube(`/cube/other?v=${asked}`);
      expect(fetch).toHaveBeenCalledTimes(asked);
    }
  });

  it("gives each recording the address of what its picture still needs", () => {
    const view = { cameras: [{ camera_id: "c", live: { r1: { preview: "a1", original: "b2" }, r2: { preview: null, original: null } } }, { camera_id: "old engine" }] } as unknown as ColourSettings;
    expect(liveColours("p 1", view)).toEqual({
      r1: { preview: "/api/projects/p%201/colour/cube/r1?of=preview&v=a1&as=2", original: "/api/projects/p%201/colour/cube/r1?of=original&v=b2&as=2" },
      r2: { preview: null, original: null },
    });
    expect(liveColours("p", null)).toEqual({});
  });

  describe("a section's and a cut's own color", () => {
    const tables = (v: string) => ({ preview: v, original: null });
    const view = {
      cameras: [{ camera_id: "c", live: { r1: tables("base"), r2: { preview: null, original: null } } }],
      grade: {
        sections: [{ start: 20, end: 40, recs: { r1: tables("s1"), r2: tables("s2") } }],
        cuts: [{ start: 40, end: 50, recs: { r1: tables("cut") } }],
      },
    } as unknown as ColourSettings;
    const shot = (start: number, end: number, recording_id: string, cut = "beat") => ({ start, end, recording_id, cut }) as unknown as Shot;
    const at = (shots: Shot[], rec: string, t: number) => {
      const url = colourAt(placeColours(liveColours("p", view), shots)[rec], t)!.preview;
      return url === AS_IS ? AS_IS : /v=(\w+)/.exec(url!)![1];
    };

    it("without cuts is where the section is, on every camera", () => {
      expect([19, 20, 39.9, 40].map((t) => at([], "r1", t))).toEqual(["base", "s1", "s1", "base"]);
      expect([19, 20].map((t) => at([], "r2", t))).toEqual([AS_IS, "s2"]);
    });

    it("never changes half way through a cut: it is in the section its middle is in", () => {
      const set = [shot(0, 18, "r1"), shot(18, 32, "r1"), shot(32, 45, "r2"), shot(45, 50, "r1")];
      expect([17.9, 18, 31.9].map((t) => at(set, "r1", t))).toEqual(["base", "s1", "s1"]);
      expect([32, 40, 44.9, 45].map((t) => at(set, "r2", t))).toEqual(["s2", "s2", "s2", AS_IS]);
    });

    it("a cut's own is only on what it shows, over all the files of its camera; a clip's cut takes the one its middle is in", () => {
      const set = [shot(20, 40, "r2"), shot(40, 44, "r1"), shot(44, 50, "r2", "continue")];
      expect([39, 40, 49.9].map((t) => at(set, "r1", t))).toEqual(["s1", "cut", "cut"]);
      expect(at(set, "r2", 47)).toBe(AS_IS);
      expect(at([shot(41, 47, "r1")], "r1", 41)).toBe("cut");
      expect(at([shot(41, 47, "r2")], "r2", 41)).toBe(AS_IS);
    });

    it("a clip's cut is in the section of the set's cut it is in, also when the clip starts late in that cut", () => {
      // the set's cut runs 20 to 44 and is in the section that ends at 40; the clip shows only its last three seconds
      const set = [shot(20, 44, "r1"), shot(44, 50, "r2")];
      const clip = [shot(41, 44, "r1")];
      const url = (shots: typeof set, from: typeof set | null, t: number) => {
        const u = colourAt(placeColours(liveColours("p", { ...view, grade: { ...view.grade, cuts: [] } } as unknown as ColourSettings), shots, false, from).r1, t)!.preview!;
        return u === AS_IS ? AS_IS : /v=(\w+)/.exec(u)![1];
      };
      expect(url(set, null, 42)).toBe("s1");
      expect(url(clip, set, 42)).toBe("s1");
      expect(url(clip, null, 42)).not.toBe("s1"); // without the set's cuts it was on its own
    });

    it("where the light changes, the lights and the sections come together", () => {
      const spans = [{ start: -1e6, end: 20, recs: { r1: tables("l1") } }, { start: 20, end: 40, recs: { r1: tables("l1s1") } }];
      const lit = { ...view, grade: { ...view.grade, lights: [{ start: 0, end: null, cameras: {} }], spans } } as unknown as ColourSettings;
      const url = (t: number) => /v=(\w+)/.exec(colourAt(placeColours(liveColours("p", lit), [shot(0, 20, "r1"), shot(20, 40, "r1"), shot(40, 50, "r1")]).r1, t)!.preview!)![1];
      expect([5, 20, 40, 60].map(url)).toEqual(["l1", "l1s1", "cut", "base"]);
    });

    it("an export holds the first cut's color before it and the last one's after it, on any file of its camera", () => {
      const two = { ...view, grade: { ...view.grade, sections: [{ start: 0, end: 40, recs: { r1: tables("s1"), r2: tables("s2") } }], cuts: [{ start: 40, end: 50, recs: { r1: tables("cut"), r2: tables("cut2") } }] } } as unknown as ColourSettings;
      const set = [shot(5, 40, "r1"), shot(40, 50, "r1")];
      const url = (beyond: boolean, rec: string, t: number) => {
        const u = colourAt(placeColours(liveColours("p", two), set, beyond)[rec], t)!.preview!;
        return u === AS_IS ? AS_IS : /v=(\w+)/.exec(u)![1];
      };
      expect([url(true, "r1", -8), url(true, "r1", 58), url(true, "r2", 58)]).toEqual(["s1", "cut", "cut2"]);
      expect([url(false, "r1", -8), url(false, "r1", 58)]).toEqual(["base", "base"]);
    });

    it("leaves everything alone when there is none", () => {
      const plain = liveColours("p", { ...view, grade: undefined } as ColourSettings);
      expect(placeColours(plain, [])).toBe(plain);
    });
  });

  it("a picture that nothing changes has a name too, so a held frame there is not given the camera's color", () => {
    expect([colourName(AS_IS), colourName("/cube/r?v=a1"), colourName(null)]).toEqual([AS_IS, "a1", null]);
  });

  it("reads a conversion, and refuses half of one", () => {
    const whole = new Uint8Array(20 + 8 * 8);
    whole[0] = 2;
    whole[21] = 0x3c; // 1.0
    const cube = parseCube(whole.buffer);
    expect([cube.size, cube.rgba.length, cube.rgba[0]]).toEqual([2, 32, 0x3c00]);
    expect(cube.detail).toBeUndefined();
    new DataView(whole.buffer).setFloat32(8, 0.5, true); // sharpen
    expect(parseCube(whole.buffer).detail).toEqual([0, 0.5, 0, 0]);
    expect(() => parseCube(whole.slice(0, 20).buffer)).toThrow();
    expect(() => parseCube(new ArrayBuffer(0))).toThrow();
  });

  it("reads each area: where it is, and a table under the picture's", () => {
    const table = 8 * 8;
    const buf = new ArrayBuffer(20 + table + 2 * (40 + table) + 8 + 3 * 8);
    const v = new DataView(buf);
    v.setUint16(0, 2, true);
    v.setUint16(2, 2, true);
    [0, 1].forEach((i) => {
      const at = 20 + table + i * (40 + table);
      [i, 0.25, 0.5, 0.5, 0.5, 30, 50, 1, i ? 0.5 : NaN, i ? 0.25 : NaN].forEach((x, k) => v.setFloat32(at + 4 * k, x, true));
      v.setUint16(at + 40, 100 + i, true);
    });
    // where the DJ is, for the second: twice a second
    const way = 20 + table + 2 * (40 + table);
    v.setFloat32(way, 2, true);
    v.setUint32(way + 4, 3, true);
    [0.5, 0.25, 0.75, 0.25, 0.75, 0.5].forEach((x, k) => v.setFloat32(way + 8 + 4 * k, x, true));
    const cube = parseCube(buf);
    expect(cube.areas).toEqual([[0, 0.25, 0.5, 0.5, 0.5, 30, 50, 1, NaN, NaN], [1, 0.25, 0.5, 0.5, 0.5, 30, 50, 1, 0.5, 0.25]]);
    expect([wayAt(cube.way!, 0.25), wayAt(cube.way!, 0.75), wayAt(cube.way!, 99), wayAt(cube.way!, -1)]).toEqual([[0.625, 0.25], [0.75, 0.375], [0.75, 0.5], [0.5, 0.25]]);
    // the one that follows is as far from them as it was put; the other stays
    expect([...whereOf(cube.areas!, wayAt(cube.way!, 0.5))]).toEqual([0.25, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5]);
    expect([cube.rgba.length, cube.rgba[32], cube.rgba[64]]).toEqual([96, 100, 101]);
    expect(() => parseCube(buf.slice(0, -2))).toThrow();
  });

  it("a cut whose color changes has its end's table, and changes over the cut on screen", () => {
    const recs = { r1: { preview: "a", original: "a", to: { preview: "b", original: null } } };
    const own = { start: 10, end: 20, locked: true, grade: {}, look: null, recs };
    const v = { cameras: [{ camera_id: "c", live: { r1: { preview: null, original: null } } }], grade: { all: {}, cameras: {}, looks: {}, cuts: [own] } } as unknown as ColourSettings;
    const shot = (start: number, end: number) => ({ start, end, camera_id: "c", recording_id: "r1", cut: "beat" }) as unknown as Shot;
    const [cut] = placeColours(liveColours("p", v), [shot(12, 18), shot(18, 30)], true).r1.spans!;
    expect(cut.over).toEqual([10, 20]); // the set's cut: a clip that shows a part of it has the colour that part has there
    expect([colourName(cut.to!.preview), cut.to!.original]).toEqual(["b", AS_IS]);
  });

  it("draws no finer than the screen or the picture, and fills a box the picture is cropped to", () => {
    expect(canvasSize({ w: 5312, h: 2988 }, { w: 640, h: 360 }, 2)).toEqual({ w: 1280, h: 720 });
    expect(canvasSize({ w: 960, h: 540 }, { w: 1200, h: 675 }, 2)).toEqual({ w: 960, h: 540 });
    expect(canvasSize({ w: 960, h: 540 }, { w: 108, h: 192 }, 1)).toEqual({ w: 341, h: 192 });
    expect(canvasSize({ w: 960, h: 540 }, { w: 0, h: 0 }, 2)).toEqual({ w: 960, h: 540 }); // not laid out yet
  });
});

describe("a table that can't be had", () => {
  const table = (size = 2) => {
    const b = new Uint8Array(20 + size ** 3 * 8);
    b[0] = size;
    return b;
  };
  const answers = (...list: (() => Response)[]) => {
    const f = vi.fn(async () => (list.length > 1 ? list.shift()! : list[0])());
    vi.stubGlobal("fetch", f);
    return f;
  };
  const ok = () => new Response(table());
  // the body is a whole table, so only the status says it isn't one
  const bad = () => new Response(table(), { status: 500 });

  it("is a failure whatever its body, and is asked for again next time", async () => {
    const f = answers(bad, ok);
    await expect(loadCube("/cube/r?v=fail1")).rejects.toThrow("500");
    await expect(loadCube("/cube/r?v=fail1")).resolves.toMatchObject({ size: 2 });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("the tables kept are held to a size, the last used ones staying", async () => {
    const most = keptTables.bytes;
    keptTables.bytes = 3 * 8 ** 3 * 8; // room for three of these
    try {
      const f = vi.fn(async () => new Response(table(8)));
      vi.stubGlobal("fetch", f);
      for (const v of ["k1", "k2", "k3"]) await loadCube(`/cube/r?v=${v}`);
      await loadCube("/cube/r?v=k1"); // used again
      await loadCube("/cube/r?v=k4"); // k2 has to go
      expect(f).toHaveBeenCalledTimes(4);
      await loadCube("/cube/r?v=k1");
      await loadCube("/cube/r?v=k3");
      expect(f).toHaveBeenCalledTimes(4);
      await loadCube("/cube/r?v=k2");
      expect(f).toHaveBeenCalledTimes(5);
    } finally {
      keptTables.bytes = most;
    }
  });

  it("many small ones stay: it is their size that counts, not how many", async () => {
    const f = answers(ok);
    for (let i = 0; i < 60; i++) await loadCube(`/cube/r?v=many${i}`);
    await loadCube("/cube/r?v=many0");
    expect(f).toHaveBeenCalledTimes(60);
  });

  const playing = () => {
    const video = document.createElement("video");
    for (const [k, v] of Object.entries({ readyState: 4, videoWidth: 640, videoHeight: 360 })) Object.defineProperty(video, k, { value: v });
    return [video, document.createElement("canvas")] as const;
  };

  it("says so for as long as its picture is up, and Try again gets it", async () => {
    answers(bad, ok);
    const stop = colourVideo(document.createElement("video"), document.createElement("canvas"), "/cube/r?v=said1");
    expect(colourTrouble()).toBeNull();
    await vi.waitFor(() => expect(colourTrouble()).toBe("table"));
    retryColours();
    await vi.waitFor(() => expect(colourTrouble()).toBeNull());
    stop();
  });

  it("so does a section's own table, and nothing is said once the picture is gone", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (url.includes("said2b") ? bad() : ok())));
    const clock = { get: () => 5, subscribe: () => () => {} };
    const stop = colourVideo(document.createElement("video"), document.createElement("canvas"), "/cube/r?v=said2", { clock, spans: [{ start: 0, end: 10, url: "/cube/r?v=said2b" }] });
    await vi.waitFor(() => expect(colourTrouble()).toBe("table"));
    stop();
    expect(colourTrouble()).toBeNull();
  });

  it("a Mac that can't draw the color says that instead", async () => {
    answers(ok);
    const stop = colourVideo(...playing(), "/cube/r?v=chip1");
    await vi.waitFor(() => expect(colourTrouble()).toBe("chip"));
    stop();
    expect(colourTrouble()).toBeNull();
  });

  it("one that can draw the color but not the Detail on it says that", async () => {
    const withDetail = table();
    new DataView(withDetail.buffer).setFloat32(4, 0.5, true);
    answers(() => new Response(withDetail));
    const gl = new Proxy({} as Record<string, unknown>, {
      get: (_, k) =>
        typeof k !== "string" || k === k.toUpperCase()
          ? k
          : () => (k === "isContextLost" ? false : k === "getExtension" ? null : k === "getShaderParameter" || k === "getProgramParameter" ? true : {}),
    });
    vi.stubGlobal("OffscreenCanvas", class { width = 1; height = 1; getContext = () => gl; });
    const [video, canvas] = playing();
    canvas.getContext = (() => ({ canvas, drawImage: () => {} })) as never;
    const stop = colourVideo(video, canvas, "/cube/r?v=detail1");
    await vi.waitFor(() => expect(colourTrouble()).toBe("detail"));
    expect(canvas.style.visibility).toBe(""); // the color itself is there
    stop();
    expect(colourTrouble()).toBeNull();
  });
});
