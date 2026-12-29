// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Shot } from "../api/types";
import { cameraGaps, cameraProblems, inUse, toLineUp } from "./cameraRows";
import type { LaneInfo } from "./timeline";

const lane = (label: string, spans: [number, number, boolean?][], unsynced: Record<string, string> = {}) =>
  ({
    camera: { id: label, label },
    blocks: spans.map(([start, end, offline = false]) => ({ start, end, offline })),
    unsynced: Object.keys(unsynced).map((id) => ({ id })),
    unsyncedStatus: unsynced,
  }) as unknown as LaneInfo;
const music = { start: 12, end: 2650 };

describe("camera problems", () => {
  it("none when every camera covers the music, files back to back, though the music file runs on", () => {
    expect(cameraProblems([lane("GOPRO 1", [[-77, 2680]]), lane("POCKET 3", [[-69, 1593.5], [1593.6, 2655]])], music)).toEqual([]);
  });
  it("says when a camera stopped, started late, stopped for good or never filmed", () => {
    const say = (spans: [number, number][]) => cameraProblems([lane("POCKET 3", spans)], music).map((p) => p.text);
    expect(say([[0, 1570], [1780, 2700]])).toEqual(["POCKET 3 stopped filming, 26:10 to 29:40"]);
    expect(say([[200, 2700]])).toEqual(["POCKET 3 started filming at 3:20"]);
    expect(say([[0, 1570]])).toEqual(["POCKET 3 stopped filming at 26:10"]);
    expect(say([])).toEqual(["POCKET 3 wasn't filming"]);
  });
  it("a hole counts from half a second", () => {
    expect(cameraGaps(lane("A", [[0, 100], [100.4, 2700]]), music)).toEqual([]);
    expect(cameraGaps(lane("A", [[0, 100], [100.5, 2700]]), music)).toEqual([{ start: 100, end: 100.5 }]);
  });
  it("two at once are one stretch with both lines kept", () => {
    const p = cameraProblems([lane("A", [[0, 100], [200, 2700]]), lane("B", [[0, 150], [300, 2700]])], music);
    expect(p).toEqual([{ start: 100, end: 300, text: "2 cameras are missing, 1:40 to 5:00", who: "2 cameras", all: ["A stopped filming, 1:40 to 3:20", "B stopped filming, 2:30 to 5:00"] }]);
  });
  it("a camera whose files are away is said once", () => {
    expect(cameraProblems([lane("A", [[0, 1000, true], [1000, 2700, true]])], music).map((p) => p.text)).toEqual(["A is offline"]);
  });
  it("a file still to line up is that, not a hole", () => {
    const l = lane("A", [[0, 100]], { r9: "manual_required" });
    expect(cameraProblems([l], music)).toEqual([]);
    expect(toLineUp([l, lane("B", [], { r1: "running" })])).toEqual([{ recId: "r9", camera: "A" }]);
  });
});

it("where a camera is used: cuts side by side are one", () => {
  const s = (start: number, end: number, camera_id: string) => ({ start, end, camera_id }) as Shot;
  expect(inUse([s(0, 4, "a"), s(4, 8, "a"), s(8, 12, "b"), s(12, 16, "a")], "a")).toEqual([{ start: 0, end: 8 }, { start: 12, end: 16 }]);
});
