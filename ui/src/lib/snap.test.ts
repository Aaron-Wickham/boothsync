import { describe, expect, it } from "vitest";
import { analysisData, song, steadyGrid } from "../test/analysisFixtures";
import { snapAt, snapLines } from "./snap";

/** 120 BPM from 10 s: a beat every 0.5 s, a bar every 2 s; drops at 410, 810 and 1710 (600 is only possible), song 2 at 1000. */
const data = analysisData();
const W = 1000;
const at = (start: number, end: number, t: number) => snapAt(data, { start, end }, W, t);

describe("snapAt", () => {
  it("lands on the nearest beat once a beat is 8 px wide", () => {
    expect(at(100, 120, 105.2)).toEqual({ t: 105, label: "Bar 48, beat 3" });
    expect(at(100, 120, 105.3)).toEqual({ t: 105.5, label: "Bar 48, beat 4" });
  });

  it("lands on the nearest bar further out", () => {
    expect(at(0, 200, 105.2)).toEqual({ t: 106, label: "Bar 49" });
    expect(at(0, 2000, 206.7)).toEqual({ t: 206, label: "Bar 99" });
  });

  it("a drop pulls first, then a song's start, from 7 px", () => {
    expect(at(400, 420, 410.13)).toEqual({ t: 410, label: "Drop 1" });
    expect(at(400, 420, 410.3)?.label).toBe("Bar 201, beat 2");
    expect(at(990, 1010, 1000.13)).toEqual({ t: 1000, label: "Song 2 starts" });
    const both = { ...data, songs: [song("s1", 10, 410.1, 120), song("s2", 410.1, 1990, 120)] };
    expect(snapAt(both, { start: 400, end: 420 }, W, 410.09)?.t).toBe(410);
  });

  it("a possible drop is not one to land on", () => {
    expect(at(590, 610, 600.1)?.label).toBe("Bar 296, beat 1");
  });

  it("stays under the pointer where there is no beat: outside the music, and where the beat is unsure", () => {
    expect(at(0, 20, 8)).toBeNull();
    expect(at(0, 20, 9.6)?.t).toBe(10);
    expect(at(1980, 2000, 1995)).toBeNull();
    expect(at(1500, 1520, 1510.1)).toBeNull();
    expect(snapAt({ ...data, grid: { ...data.grid, beats: [] } }, { start: 0, end: 20 }, W, 12)).toBeNull();
    expect(snapAt(data, { start: 0, end: 20 }, 0, 12)).toBeNull();
  });

  it("a beat before the first bar says so", () => {
    const grid = steadyGrid();
    grid.beats = grid.beats.map((b, i) => (i < 2 ? { ...b, bar: 0, beat_in_bar: 3 + i } : b));
    expect(snapAt({ drops: [], songs: [], grid }, { start: 0, end: 20 }, W, 10.1)?.label).toBe("Before bar 1");
  });
});

describe("snapLines", () => {
  const lines = (start: number, end: number) => snapLines(data.grid, { start, end }, W);
  it("beats with their bars, then only bars, then none: the lines are where a scrub lands", () => {
    expect(lines(100, 120).bars).toHaveLength(10);
    expect(lines(100, 120).beats.length).toBeGreaterThan(29);
    expect(lines(100, 300).beats).toEqual([]);
    expect(lines(100, 300).bars.length).toBeGreaterThan(90);
    expect(lines(0, 2000)).toEqual({ beats: [], bars: [] });
  });
  it("none where the beat is unsure", () => {
    expect(lines(1505, 1525)).toEqual({ beats: [], bars: [] });
  });
});
