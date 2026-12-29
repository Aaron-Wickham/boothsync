// @vitest-environment node
import { describe, expect, it } from "vitest";
import { playheadGaps, playheadMask, type TextBox } from "./playheadGaps";

const box = (left: number, right: number, top: number, bottom: number): TextBox => ({ left, right, top, bottom });

describe("the playhead line round a row's words", () => {
  const song = box(8, 60, 32, 44);
  const file = box(8, 70, 200, 212);
  it("breaks at every word it would cross, and nowhere else", () => {
    expect(playheadGaps(20, [file, song, box(100, 140, 90, 102)])).toEqual([[31, 45], [199, 213]]);
    expect(playheadGaps(80, [file, song])).toEqual([]);
  });
  it("counts its ring: standing just beside the first letter still clears it", () => {
    expect(playheadGaps(6, [song])).toHaveLength(1);
    expect(playheadGaps(4, [song])).toHaveLength(0);
  });
  it("joins words on one line (a camera's number and its name)", () => {
    expect(playheadGaps(20, [box(4, 20, 100, 116), box(22, 60, 102, 114)])).toEqual([[99, 117]]);
  });
  it("is a mask with a hole per gap, or none", () => {
    expect(playheadMask([])).toBe("");
    expect(playheadMask([[31, 45]])).toBe("linear-gradient(to bottom, black 31.0px, transparent 31.0px, transparent 45.0px, black 45.0px)");
  });
});
