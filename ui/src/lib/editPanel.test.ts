// @vitest-environment node
import { FX } from "./fxFixture";
import { describe, expect, it } from "vitest";
import type { CameraShare, EditNote, EditView } from "../api/types";
import {
  autoRateText,
  coverageFraction,
  footageIn,
  kindOverrideIsCustom,
  energyHelp,
  equalPercent,
  generateBlock,
  kindDefault,
  rampSteps,
  scaleRate,
  mixReason,
  mixTotal,
  partOverrideAt,
  withPartOverride,
  whyCut,
  inSentence,
} from "./editPanel";

const share = (camera_id: string, target: number, actual: number): CameraShare => ({ camera_id, target, actual, no_footage_s: 0 });

describe("mixReason: why the actual share differs from the target", () => {
  const notes: EditNote[] = [{ code: "x", text: "Cam 3 has no footage before 12:00.", camera_id: "c3" }];
  it("is empty within 5 percentage points", () => {
    expect(mixReason(share("c1", 0.4, 0.44), { notes, coverage: 1, locks: false })).toBeNull();
  });
  it("takes the engine's note for the camera first", () => {
    expect(mixReason(share("c3", 0.4, 0.11), { notes, coverage: 0.5, locks: true })).toBe("Cam 3 has no footage before 12:00.");
  });
  it("then coverage, a zero target, locks, and the general line", () => {
    expect(mixReason(share("c1", 0.4, 0.11), { notes: [], coverage: 0.58, locks: true })).toBe("Has footage for 58% of the set.");
    expect(mixReason(share("c1", 0, 0.2), { notes: [], coverage: 1, locks: true })).toBe("Used only where no other camera has footage.");
    expect(mixReason(share("c1", 0.4, 0.2), { notes: [], coverage: 1, locks: true })).toBe("Locked cuts fix part of the mix.");
    expect(mixReason(share("c1", 0.4, 0.2), { notes: [], coverage: 1, locks: false })).toBe("Drops, and parts with no clear beat, pull it off target.");
  });
});

describe("mix numbers", () => {
  it("equal share rounds to whole percent", () => {
    expect(equalPercent(3)).toBe(33);
    expect(equalPercent(2)).toBe(50);
  });
  it("totals the sliders", () => {
    expect(mixTotal([40, 40, 40])).toBe(120);
  });
  it("coverage is the fraction of the set with footage, overlaps counted once", () => {
    const blocks = [{ start: 0, end: 50 }, { start: 40, end: 80 }, { start: 150, end: 300 }] as never;
    expect(coverageFraction(blocks, 200)).toBeCloseTo((80 + 50) / 200);
  });
});

describe("copy", () => {
  it("Energy help names the drop cut rate the engine uses", () => {
    expect(energyHelp(0.5)).toBe("Drops cut every 8 beats.");
    expect(energyHelp(1)).toBe("Drops cut every 4 beats.");
    expect(energyHelp(2)).toBe("Drops cut every 2 beats.");
  });
  it("Cut every: Auto help line per part kind", () => {
    expect(autoRateText("build", 1)).toBe("Auto: 16 to 2, faster toward the drop.");
    // a verse holds a little longer than its rate and a hook a little less, as the engine cuts them
    expect(autoRateText("verse", 1)).toBe("Auto: about 8 beats at Normal.");
    expect(autoRateText("hook", 1)).toBe("Auto: about 8 beats at Normal.");
    expect(autoRateText("drop", 1)).toBe("Auto: 4 beats at Normal.");
    expect(autoRateText("breakdown", 2)).toBe("Auto: 8 beats at Faster.");
  });
  it("why it cut", () => {
    expect(whyCut("beat")).toBe("On the beat");
    expect(whyCut("kick")).toBe("On a kick, where the beat is unclear");
    expect(whyCut("lock")).toBe("Next to a locked cut");
    expect(whyCut("hand")).toBe("You placed this cut");
    expect(whyCut("song")).toBe("Start of a song");
  });
});

describe("part overrides are keyed by a time inside the part", () => {
  const part = { start: 300, end: 410 };
  it("finds and replaces the override of a part, drops it when empty", () => {
    const list = [{ t: 305, rate: 4 as const }, { t: 500, rate: 8 as const }];
    expect(partOverrideAt(list, part)).toEqual({ t: 305, rate: 4 });
    expect(withPartOverride(list, part, { rate: 16 })).toEqual([{ t: 305, rate: 16 }, { t: 500, rate: 8 }]);
    expect(withPartOverride(list, part, { rate: null })).toEqual([{ t: 500, rate: 8 }]);
    expect(withPartOverride([], part, { rate: 2 })).toEqual([{ t: 355, rate: 2 }]);
    expect(withPartOverride([{ t: 305, rate: 4 }], part, { ratios: { c1: 50 } })).toEqual([{ t: 305, rate: 4, ratios: { c1: 50 } }]);
  });
});

describe("generateBlock: why Make cuts is disabled", () => {
  const v = (over: Partial<EditView>): EditView => ({ status: "blocked", edit: null, settings: { energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] }, effects: FX, footage: {}, blocked_reason: null, warning: null, ...over });
  it("names the analysis state, or sync", () => {
    expect(generateBlock(v({ blocked_reason: "no_analysis" }), { phase: "running", pct: 42 })).toEqual({ text: "Waiting for the music analysis (42%).", link: false });
    expect(generateBlock(v({ blocked_reason: "no_analysis" }), { phase: "queued", pct: null })?.text).toBe("Music analysis is queued.");
    expect(generateBlock(v({ blocked_reason: "no_analysis" }), { phase: "failed", pct: null })?.text).toBe("Fix the music analysis in the song map first.");
    expect(generateBlock(v({ blocked_reason: "no_synced_camera" }), { phase: "ready", pct: null })).toEqual({ text: "No camera is in time with the music yet.", link: true });
    expect(generateBlock(v({ status: "none" }), { phase: "ready", pct: null })).toBeNull();
  });
});

describe("the engine's ramp_steps, kind defaults and Energy", () => {
  it("ramps a build's quarters in powers of two, ties toward the end", () => {
    expect(rampSteps(16, 2)).toEqual([16, 8, 4, 2]);
    expect(rampSteps(8, 2)).toEqual([8, 4, 4, 2]);
    expect(rampSteps(2, 8)).toEqual([2, 4, 4, 8]);
    expect(rampSteps(32, 2)).toEqual([32, 16, 4, 2]);
    expect(rampSteps(8, 8)).toEqual([8, 8, 8, 8]);
  });
  it("scales kind, song and default rates by Energy, clipped 2–32", () => {
    expect(scaleRate(8, 0.5)).toBe(16);
    expect(scaleRate(8, 2)).toBe(4);
    expect(scaleRate(2, 2)).toBe(2);
    expect(scaleRate(32, 0.5)).toBe(32);
  });
  it("gives each kind's default, a build's as its ramp", () => {
    expect(kindDefault("drop", 1)).toBe(4);
    expect(kindDefault("breakdown", 2)).toBe(8);
    expect(kindDefault("build", 1)).toEqual([16, 2]);
    expect(kindDefault("build", 0.5)).toEqual([32, 4]);
    expect(kindDefault("build", 2)).toEqual([8, 2]);
  });
});

describe("footageIn", () => {
  const b = (start: number, end: number, status = "ok") => ({ start, end, status, offline: false }) as never;
  const cut = { start: 100, end: 200 };
  it("all, part or none of a cut", () => {
    expect(footageIn([b(0, 300)], cut)).toBe("all");
    expect(footageIn([b(0, 150), b(150, 300)], cut)).toBe("all"); // back-to-back files
    expect(footageIn([b(0, 150)], cut)).toBe("part");
    expect(footageIn([b(0, 120), b(180, 300)], cut)).toBe("part"); // a gap inside
    expect(footageIn([b(0, 100), b(200, 300)], cut)).toBe("none"); // touching its edges only
    expect(footageIn(undefined, cut)).toBe("none");
  });
  it("only placed footage counts", () => {
    expect(footageIn([b(0, 300, "pending")], cut)).toBe("none");
  });
});

describe("kindOverrideIsCustom", () => {
  const set = { c1: 50, c2: 50 };
  it("a value equal to the default at this Energy is not custom", () => {
    const drop = kindDefault("drop", 1) as number;
    const build = kindDefault("build", 1) as [number, number];
    expect(kindOverrideIsCustom("drop", 1, { rate: drop }, set)).toBe(false);
    expect(kindOverrideIsCustom("build", 1, { ramp: [build[0], build[1]] }, set)).toBe(false);
    expect(kindOverrideIsCustom("drop", 1, { ratios: { c1: 50, c2: 50 } }, set)).toBe(false);
    expect(kindOverrideIsCustom("drop", 1, undefined, set)).toBe(false);
  });
  it("a different value is custom", () => {
    expect(kindOverrideIsCustom("drop", 1, { rate: 32 }, set)).toBe(true);
    expect(kindOverrideIsCustom("build", 1, { ramp: [4, 4] }, set)).toBe(true);
    expect(kindOverrideIsCustom("drop", 1, { ratios: { c1: 70, c2: 30 } }, set)).toBe(true);
  });
});

describe("inSentence", () => {
  it("lowers a label but keeps DJ", () => {
    expect(inSentence("At the DJ")).toBe("at the DJ");
    expect(inSentence("Motion (Zoom in, aimed at the DJ)")).toBe("motion (zoom in, aimed at the DJ)");
  });
});
