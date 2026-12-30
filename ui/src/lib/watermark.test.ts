// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Watermark } from "../api/types";
import { OWN, RECIPE, SET_PRESETS, videoView } from "../test/videoFixtures";
import { asPicked } from "./videoRecipe";
import { added, atSpot, boxOf, dragged, filled, inSight, percentOf, replaced, sized, sizeRange, snapped, spotOf, withBox } from "./watermark";

const F = { w: 3840, h: 2160 };
const image = (width: number, height: number) => ({ id: "a".repeat(16), name: "logo.png", width, height });
const mark = (width = 1920, height = 1080): Watermark => ({ image: "a".repeat(16), name: "logo.png", width, height, on: true, opacity: 100, places: {} });

describe("a watermark's place", () => {
  it("can be typed as big and as small as the engine takes, and no more", () => {
    const f = { w: 1920, h: 1080 };
    const wide = sizeRange(mark(2000, 500), f);
    expect(wide.max).toBe(432);
    const at = (m: Watermark, p: number) => Object.values(withBox(m, sized({ x: 0, y: 0, w: 10, h: 10 }, Math.round((m.width * p) / 100), m), f, "1.78").places)[0].size;
    for (const m of [mark(2000, 500), mark(200, 200), mark(37, 900), mark(8000, 8000)]) {
      const { min, max } = sizeRange(m, f);
      expect(at(m, min)).toBeGreaterThanOrEqual(0.001);
      expect(at(m, max)).toBeLessThanOrEqual(8);
      expect(min).toBeLessThan(max);
    }
  });
  it("a 1080p overlay fills a 4K video at 200%, and the same mark is 100% on a 1080p one", () => {
    const m = added(image(1920, 1080), videoView());
    expect(boxOf(m, videoView())).toEqual({ x: 0, y: 0, w: 3840, h: 2160 });
    expect(percentOf(boxOf(m, videoView())!, m)).toBe(200);
    const small = videoView({ size: "1080" });
    expect(percentOf(boxOf(m, small)!, m)).toBe(100);
  });
  it("a logo goes bottom right inside the margin, never enlarged", () => {
    const m = added(image(400, 100), videoView());
    const b = boxOf(m, videoView())!;
    expect(b).toEqual({ x: 3840 - 86 - 400, y: 2160 - 86 - 100, w: 400, h: 100 });
    expect(spotOf(b, F)).toBe("bottom-right");
  });
  it("on an upright video a new one has no place there yet: the engine says it (top right)", () => {
    const upright = videoView({}, { shape: "0.56", made: { ...videoView().made, w: 1080, h: 1920 } });
    for (const m of [added(image(400, 100), upright), added(image(1920, 1080), upright)]) expect(Object.keys(m.places)).toEqual(["1.78"]);
    expect(Object.keys(added(image(1080, 1920), upright).places)).toEqual(["0.56"]); // made as an upright overlay: it fills
  });
  it("typed pixels come back as typed, at every size and place", () => {
    const m = mark(333, 77);
    for (const b of [{ x: 1, y: 2, w: 333, h: 77 }, { x: 3001, y: 1999, w: 501, h: 116 }, { x: -20, y: -5, w: 87, h: 20 }]) expect(boxOf(withBox(m, b, F, "1.78"), videoView())).toEqual(b);
  });
  it("halves round up, as in the engine (engine/tests/test_watermark.py)", () => {
    const m = { ...mark(900, 300), places: { "1.78": { x: 0.8864583333, y: 1957 / 2160, size: 700 / 2160 } } };
    expect(boxOf(m, videoView())).toMatchObject({ w: 700, h: 233, y: 1841 });
  });
  it("in a shape without a place of its own, it is where the engine says", () => {
    const m = withBox(mark(), { x: 0, y: 0, w: 1920, h: 1080 }, F, "1.78");
    expect(boxOf(m, videoView({}, { shape: "0.56", watermark: { x: 5, y: 6, w: 70, h: 80, percent: 1, enlarged: false } }))).toMatchObject({ x: 5, y: 6, w: 70, h: 80 });
  });
  it("the shape set last is kept last: a new shape starts from it", () => {
    let m = withBox(mark(), { x: 0, y: 0, w: 100, h: 56 }, F, "1.78");
    m = withBox(m, { x: 0, y: 0, w: 100, h: 56 }, { w: 1080, h: 1080 }, "1.00");
    m = withBox(m, { x: 9, y: 0, w: 100, h: 56 }, F, "1.78");
    expect(Object.keys(m.places)).toEqual(["1.00", "1.78"]);
  });
  it("never leaves the picture", () => {
    expect(inSight({ x: 99999, y: -99999, w: 400, h: 100 }, F)).toEqual({ x: 3800, y: -90, w: 400, h: 100 });
  });
  it("fills: its own shape covers all of it, another fits inside", () => {
    expect(filled(mark(), { w: 854, h: 480 })).toMatchObject({ w: 854, h: 480 });
    expect(filled(mark(1000, 1000), F)).toEqual({ x: 840, y: 0, w: 2160, h: 2160 });
    expect(filled(mark(4000, 1000), F)).toEqual({ x: 0, y: 600, w: 3840, h: 960 });
  });
  it("sizes around its middle and keeps its shape", () => {
    expect(sized({ x: 100, y: 100, w: 200, h: 100 }, 400, mark(200, 100))).toEqual({ x: 0, y: 50, w: 400, h: 200 });
  });
  it("snaps to the middle, the margins and the edges, and not from afar", () => {
    expect(snapped({ x: 1715, y: 1970, w: 400, h: 100 }, F, 20)).toEqual({ box: { x: 1720, y: 1974, w: 400, h: 100 }, lines: { x: [1920], y: [2074] } });
    expect(snapped({ x: 800, y: 700, w: 400, h: 100 }, F, 20)).toEqual({ box: { x: 800, y: 700, w: 400, h: 100 }, lines: { x: [], y: [] } });
  });
  it("a corner dragged keeps the one across still, and the shape", () => {
    const m = mark(200, 100);
    const b = { x: 1000, y: 1000, w: 200, h: 100 };
    expect(dragged(b, "se", 200, 100, m, F)).toEqual({ x: 1000, y: 1000, w: 400, h: 200 });
    expect(dragged(b, "nw", -200, -100, m, F)).toEqual({ x: 800, y: 900, w: 400, h: 200 });
    expect(dragged(b, "se", -9999, -9999, m, F).w).toBeGreaterThanOrEqual(8);
  });
  it("every spot is found again", () => {
    for (const s of ["top-left", "top", "left", "center", "bottom-right"] as const) expect(spotOf(atSpot({ x: 0, y: 0, w: 401, h: 99 }, F, s), F)).toBe(s);
  });
  it("a built-in preset leaves it, your own brings its own", () => {
    const now = { ...RECIPE, watermark: mark() };
    expect(asPicked(SET_PRESETS[1], now).watermark).toEqual(now.watermark);
    expect(asPicked(OWN, now).watermark).toBeNull();
  });
  it("another image keeps the place and the opacity", () => {
    const m = { ...withBox(mark(), { x: 10, y: 20, w: 192, h: 108 }, F, "1.78"), opacity: 40 };
    expect(replaced(m, { ...image(64, 64), id: "b".repeat(16) })).toMatchObject({ image: "b".repeat(16), width: 64, opacity: 40, places: m.places });
  });
});
