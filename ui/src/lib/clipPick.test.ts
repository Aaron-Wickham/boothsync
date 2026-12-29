// @vitest-environment node
import { describe, expect, it } from "vitest";
import { analysisData } from "../test/analysisFixtures";
import { dragPick, dropsIn, firstPick, movePick, pickTooShort, songView } from "./clipPick";

const data = analysisData();
const view = { start: 100, end: 300 };

describe("Add a clip: the part picked", () => {
  it("shows a song with a little of the mix either side, inside the set", () => {
    const v = songView(data, 0);
    expect(v.start).toBe(Math.max(0, data.songs[0].start - 8));
    expect(v.end).toBe(Math.min(data.duration_s, data.songs[0].end + 8));
    expect(songView(data, 99)).toEqual({ start: 0, end: data.duration_s });
  });
  it("lists only the drops in it, in order", () => {
    const v = songView(data, 0);
    const got = dropsIn(data, v).map((d) => d.t);
    expect(got).toContain(410);
    expect(got).toEqual([...got].sort((a, b) => a - b));
    expect(got.every((t) => t >= v.start && t < v.end)).toBe(true);
  });
  it("drags either way, 60 s at most, and never outside the view", () => {
    expect(dragPick(150, 190, view)).toEqual({ start: 150, end: 190 });
    expect(dragPick(150, 120, view)).toEqual({ start: 120, end: 150 });
    expect(dragPick(150, 280, view)).toEqual({ start: 150, end: 210 });
    expect(dragPick(280, 999, view)).toEqual({ start: 280, end: 300 });
  });
  it("moves one end, kept 15 to 60 s long", () => {
    const p = { start: 150, end: 180 };
    expect(movePick(p, "end", 155, view)).toEqual({ start: 150, end: 165 });
    expect(movePick(p, "end", 290, view)).toEqual({ start: 150, end: 210 });
    expect(movePick(p, "start", 90, view)).toEqual({ start: 120, end: 180 });
  });
  it("stays in the view when the part is too short to be 15 s there", () => {
    expect(movePick({ start: 0, end: 5 }, "start", 3, { start: 0, end: 300 })).toEqual({ start: 0, end: 5 });
    expect(movePick({ start: 290, end: 300 }, "end", 295, { start: 0, end: 300 })).toEqual({ start: 290, end: 300 });
  });
  it("starts from 30 s in the middle, and knows a part too short", () => {
    expect(firstPick(view)).toEqual({ start: 185, end: 215 });
    expect(pickTooShort({ start: 0, end: 14.9 })).toBe(true);
    expect(pickTooShort({ start: 0, end: 15 })).toBe(false);
  });
});
