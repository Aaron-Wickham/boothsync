// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Camera, MediaInfo } from "../api/types";
import { inFullSet, oddShape } from "./cameraShape";

const media = (width: number, height: number) => ({ width, height }) as MediaInfo;
const cam = (w: number, h: number, full_set: boolean | null = null) =>
  ({ recordings: [{ media: [media(w, h)] }], full_set }) as unknown as Camera;
const project = { settings: { width: 3840, height: 2160, fps: null } };

describe("a camera's shape against the set's", () => {
  it("a portrait phone or a square picture in a landscape set is odd; 4:3, a GoPro's 8:7 and 16:9 are not", () => {
    expect(oddShape(project, cam(1080, 1920))).toBe(true);
    expect(oddShape(project, cam(1080, 1080))).toBe(true);
    expect(oddShape(project, cam(5312, 4648))).toBe(false);
    expect(oddShape(project, cam(1440, 1080))).toBe(false);
    expect(oddShape(project, cam(1920, 1080))).toBe(false);
  });
  it("is in the full set by shape until its switch says otherwise", () => {
    expect(inFullSet(project, cam(1080, 1920))).toBe(false);
    expect(inFullSet(project, cam(1080, 1920, true))).toBe(true);
    expect(inFullSet(project, cam(1920, 1080))).toBe(true);
    expect(inFullSet(project, cam(1920, 1080, false))).toBe(false);
  });
});
