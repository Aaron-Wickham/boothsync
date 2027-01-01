import { describe, expect, it } from "vitest";
import type { EventSetView } from "../api/types";
import { cam, project, rec, sync } from "../test/fixtures";
import { cameraOn, edgeFits, filmedS, filmedText, missing, moveEdge, newSet, numbered, shared } from "./eventSets";
import { laneData } from "./timeline";

const H = 3600;
const set = (id: string, start: number, end: number, over: Partial<EventSetView> = {}): EventSetView => ({
  id, name: id, start, end, cameras: {}, project_id: null, folder: null, state: "none", on: [], not_ready: null, filmed_s: {}, progress: null, error: null, error_code: null, ...over,
});
const at = (offset_s: number) => ({ ...sync("ok"), offset_s });
// the night this was made for: camera 3 stops for a while near the end of the first set, camera 4 starts with the second
const lanes = laneData(
  project({
    cameras: [
      cam("Booth", [rec("b", { duration_s: 4 * H })]),
      cam("Crowd", [rec("c1", { duration_s: 3000 }), rec("c2", { duration_s: 3 * H })]),
      cam("Late", [rec("l", { duration_s: 3 * H })]),
    ],
    sync: { b: at(0), c1: at(0), c2: at(3900), l: at(4100) },
  }),
  [],
);
const [booth, crowd, late] = lanes;

describe("which cameras a set gets", () => {
  const first = set("first", 0, 4080);
  it("one that stopped for a while stays on, and says how much it filmed", () => {
    expect(filmedS(crowd, first)).toBeCloseTo(3180);
    expect(cameraOn(crowd, first)).toBe(true);
    expect(filmedText(crowd, first)).toBe("Filmed 53 min of 1 h 8 min");
    expect(filmedText(booth, first)).toBeNull();
  });
  it("one that wasn't recording is off, and can't be turned on", () => {
    expect(cameraOn(late, first)).toBe(false);
    expect(cameraOn(late, { ...first, cameras: { late: true } })).toBe(false);
    expect(filmedText(late, first)).toBe("Wasn't recording");
  });
  it("one that filmed under a tenth starts off, and a switch is kept", () => {
    const over = { ...first, end: 4400 };
    expect(cameraOn(late, over)).toBe(false);
    expect(cameraOn(late, { ...over, cameras: { late: true } })).toBe(true);
    expect(cameraOn(booth, { ...over, cameras: { booth: false } })).toBe(false);
  });
  it("says what is missing", () => {
    expect(missing(first, lanes, 9000)).toBeNull();
    expect(missing({ ...first, name: " " }, lanes, 9000)).toBe("name this set");
    expect(missing({ ...first, cameras: { booth: false, crowd: false } }, lanes, 9000)).toBe("turn on a camera");
    expect(missing(first, [late], 9000)).toBe("no camera was recording");
    expect(missing(first, lanes, 4000)).toBe("keep it inside the music");
  });
});

describe("edges", () => {
  it("sets nobody named are numbered in the order of the night, and a name is kept", () => {
    const names = (...s: EventSetView[]) => numbered(s).map((x) => x.name);
    expect(names(set("a", 500, 900, { name: "Set 1" }), set("b", 0, 500, { name: "" }), set("c", 200, 600, { name: "Marisol" }))).toEqual(["Set 1", "Marisol", "Set 3"]);
    expect(names(set("a", 0, 100, { name: "" }), set("b", 100, 200, { name: "Set 1", state: "made" }))).toEqual(["Set 2", "Set 1"]);
  });
  it("a new set ends where the next one starts, or with the music", () => {
    const sets = [set("a", 0, 3600, { name: "Set 2" }), set("b", 5000, 9000, { name: "Opener" })];
    const s = newSet(sets, 3500.04, 9000.07)!;
    expect([s.start, s.end]).toEqual([3500, 5000]);
    expect(newSet(sets, 6000, 9000.07)!.end).toBe(9000);
    expect(newSet(sets, 8995, 9000.07)).toBeNull();
  });
  it("land on tenths, stay in the music, and keep ten seconds", () => {
    const s = set("a", 100, 200);
    expect(moveEdge(s, "start", 42.26, 300).start).toBe(42.3);
    expect(moveEdge(s, "start", -5, 300).start).toBe(0);
    expect(moveEdge(s, "start", 199, 300).start).toBe(190);
    expect(moveEdge(s, "end", 900, 300.07).end).toBe(300);
    expect(moveEdge(s, "end", 0, 300).end).toBe(110);
    expect(edgeFits(s, "end", 105)).toBe(false);
    expect(edgeFits(s, "end", 110)).toBe(true);
  });
  it("finds the minutes sets share, also under one that holds another", () => {
    expect(shared([set("a", 0, 100), set("b", 90, 200), set("c", 200, 300)])).toEqual([{ start: 90, end: 100 }]);
    expect(shared([set("a", 0, 100), set("b", 20, 40), set("c", 60, 120)])).toEqual([{ start: 20, end: 40 }, { start: 60, end: 100 }]);
  });
});
