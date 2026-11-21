import { describe, expect, it } from "vitest";
import { DEFAULT_SIZES, densityOf, laneVars, sanitizeSizes } from "./laneSizes";

describe("lane sizes", () => {
  it("the defaults set nothing, so tokens.css stays the source", () => {
    expect(laneVars(DEFAULT_SIZES)).toEqual({});
  });
  it("one size for every lane scales each lane's tall and short heights", () => {
    const v = laneVars({ scale: 1.5, rows: {}, headW: null }) as Record<string, string>;
    expect(v["--master-lane-h"]).toBe("96px");
    expect(v["--master-lane-short-h"]).toBe("48px");
    expect(v["--lane-h"]).toBe("60px");
  });
  it("a lane's own height sits on top of the shared size, only for that lane", () => {
    const v = laneVars({ scale: 1, rows: { cuts: 2 }, headW: 240 }) as Record<string, string>;
    expect(v["--edit-lane-h"]).toBe("80px");
    expect(v["--edit-lane-short-h"]).toBe("56px");
    expect(v["--master-lane-h"]).toBeUndefined();
    expect(v["--lane-head-w"]).toBe("240px");
  });
  it("S, M and L", () => {
    expect(densityOf(1)).toBe("M");
    expect(densityOf(0.75)).toBe("S");
    expect(densityOf(1.2)).toBeNull();
  });
  it("stored sizes are made safe", () => {
    expect(sanitizeSizes({ scale: 99, rows: { music: -3, bogus: 2 }, headW: 5 })).toEqual({ scale: 2.5, rows: { music: 0.5 }, headW: 120 });
    expect(sanitizeSizes("nope")).toEqual(DEFAULT_SIZES);
  });
});
