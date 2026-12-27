import { describe, expect, it } from "vitest";
import type { ColourSettings } from "../api/types";
import { canvasSize, liveColours, parseCube } from "./liveColour";

describe("live colour", () => {
  it("gives each recording the address of what its picture still needs", () => {
    const view = { cameras: [{ camera_id: "c", live: { r1: { preview: "gp_log-v3-9", original: "gp_log-v3-9" }, r2: { preview: null, original: null } } }, { camera_id: "old engine" }] } as unknown as ColourSettings;
    expect(liveColours("p 1", view)).toEqual({
      r1: { preview: "/api/projects/p%201/colour/cube/r1?v=gp_log-v3-9", original: "/api/projects/p%201/colour/cube/r1?v=gp_log-v3-9" },
      r2: { preview: null, original: null },
    });
    expect(liveColours("p", null)).toEqual({});
  });

  it("reads a conversion, and refuses half of one", () => {
    const whole = new Uint8Array(4 + 8 * 4);
    whole[0] = 2;
    whole[4] = 200;
    const cube = parseCube(whole.buffer);
    expect([cube.size, cube.rgba.length, cube.rgba[0]]).toEqual([2, 32, 200]);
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
