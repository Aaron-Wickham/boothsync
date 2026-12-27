import { afterEach, describe, expect, it, vi } from "vitest";
import type { ColourSettings } from "../api/types";
import { canvasSize, liveColours, loadCube, parseCube } from "./liveColour";

afterEach(() => void vi.unstubAllGlobals());

describe("live colour", () => {
  it("keeps a table under its name, and never one the engine says isn't that colour", async () => {
    const answer = (kept: string) => vi.fn(async () => new Response(new Uint8Array([2, ...new Array(67).fill(0)]), { headers: { "Cache-Control": kept } }));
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
      r1: { preview: "/api/projects/p%201/colour/cube/r1?of=preview&v=a1", original: "/api/projects/p%201/colour/cube/r1?of=original&v=b2" },
      r2: { preview: null, original: null },
    });
    expect(liveColours("p", null)).toEqual({});
  });

  it("reads a conversion, and refuses half of one", () => {
    const whole = new Uint8Array(4 + 8 * 8);
    whole[0] = 2;
    whole[5] = 0x3c; // 1.0
    const cube = parseCube(whole.buffer);
    expect([cube.size, cube.rgba.length, cube.rgba[0]]).toEqual([2, 32, 0x3c00]);
    expect(() => parseCube(whole.slice(0, 20).buffer)).toThrow();
    expect(() => parseCube(new ArrayBuffer(0))).toThrow();
  });

  it("draws no finer than the screen or the picture, and fills a box the picture is cropped to", () => {
    expect(canvasSize({ w: 5312, h: 2988 }, { w: 640, h: 360 }, 2)).toEqual({ w: 1280, h: 720 });
    expect(canvasSize({ w: 960, h: 540 }, { w: 1200, h: 675 }, 2)).toEqual({ w: 960, h: 540 });
    expect(canvasSize({ w: 960, h: 540 }, { w: 108, h: 192 }, 1)).toEqual({ w: 341, h: 192 });
    expect(canvasSize({ w: 960, h: 540 }, { w: 0, h: 0 }, 2)).toEqual({ w: 960, h: 540 }); // not laid out yet
  });
});
