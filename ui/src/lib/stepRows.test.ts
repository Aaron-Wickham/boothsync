import { describe, expect, it } from "vitest";
import { rowAttrs, stepRows, type StepRows } from "./stepRows";

const litRows = (r: StepRows) => Object.entries(r).filter(([, on]) => on).map(([row]) => row);

describe("stepRows", () => {
  it("each step lights the rows it works on, over the same five rows", () => {
    expect(litRows(stepRows("drops"))).toEqual(["sections", "music"]);
    expect(litRows(stepRows("cuts"))).toEqual(["sections", "music", "cuts", "cameras"]);
    expect(litRows(stepRows("motion"))).toEqual(["sections", "music", "motion"]);
    expect(litRows(stepRows("export"))).toEqual(["music"]);
    expect(litRows(stepRows("clips"))).toEqual(["sections", "music"]);
    for (const s of ["drops", "cuts", "motion", "export", "clips"] as const) expect(Object.keys(stepRows(s))).toEqual(["sections", "music", "cuts", "motion", "cameras"]);
  });

  it("a clip open lights its own cuts and Motion", () => {
    expect(litRows(stepRows("clips", true))).toEqual(["music", "cuts", "motion"]);
    expect(stepRows("cuts", true)).toEqual(stepRows("cuts"));
  });

  it("a row says whether it is lit, never a size: no step resizes a row", () => {
    expect(rowAttrs("cuts", stepRows("drops"))).toEqual({ "data-row": "cuts", "data-lit": "false" });
    expect(rowAttrs("cuts", undefined)).toEqual({ "data-row": "cuts" });
  });
});
