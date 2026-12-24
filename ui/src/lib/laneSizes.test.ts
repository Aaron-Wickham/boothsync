import { describe, expect, it } from "vitest";
import { DEFAULT_SIZES, densityOf, laneVars, sanitizeSizes } from "./laneSizes";

describe("lane sizes", () => {
  it("the defaults set nothing, so tokens.css stays the source", () => {
    expect(laneVars(DEFAULT_SIZES)).toEqual({});
  });
  it("one size scales Music, Cuts and the cameras; Songs, Sections and Motion never change", () => {
    const v = laneVars({ scale: 1.5, rows: {}, headW: null }) as Record<string, string>;
    expect(v).toEqual({ "--master-lane-h": "84px", "--edit-lane-h": "48px", "--lane-h": "42px" });
  });
  it("a lane's own height sits on top of the shared size, only for that lane", () => {
    const v = laneVars({ scale: 1, rows: { cuts: 2 }, headW: 240 }) as Record<string, string>;
    expect(v).toEqual({ "--edit-lane-h": "64px", "--lane-head-w": "240px" });
  });
  it("a small lane still fits its name", () => {
    const v = laneVars({ scale: 0.6, rows: {}, headW: null }) as Record<string, string>;
    expect(v["--lane-h"]).toBe("24px");
  });
  it("S, M and L", () => {
    expect(densityOf(1)).toBe("M");
    expect(densityOf(0.75)).toBe("S");
    expect(densityOf(1.2)).toBeNull();
  });
  it("stored sizes are made safe", () => {
    expect(sanitizeSizes({ scale: 99, rows: { music: -3, sections: 2, bogus: 2 }, headW: 5 })).toEqual({ scale: 2.5, rows: { music: 0.5 }, headW: 148 });
    expect(sanitizeSizes("nope")).toEqual(DEFAULT_SIZES);
  });
});
