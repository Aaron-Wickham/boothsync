// @vitest-environment node
import { describe, expect, it } from "vitest";
import { chipSide } from "./ExportHandles";

describe("the Export handles' chips", () => {
  it("sit centred under the handle in the middle of the lane", () => {
    expect(chipSide(400, "End · 15 s", 800)).toBe("");
  });
  it("move to the handle's left near the lane's right edge, and to its right near the left edge, so they never hang off", () => {
    expect(chipSide(795, "End · 15 s", 800)).toBe(" to-left");
    expect(chipSide(4, "Start · 15 s before", 800)).toBe(" to-right");
  });
});
