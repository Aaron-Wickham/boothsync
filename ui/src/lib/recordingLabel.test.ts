// @vitest-environment node
import { describe, expect, it } from "vitest";
import { cam, project, rec, sync } from "../test/fixtures";
import { recordingLabel } from "./recordingLabel";

describe("recordingLabel", () => {
  it("is the stem with no suffix when the name is unique in its camera", () => {
    const r = rec("r1", { files: ["/a/Card A/GX010024.MP4"] });
    const c = cam("Cam 1", [r]);
    expect(recordingLabel(r, c, project({ cameras: [c] }))).toEqual({ name: "GX010024", suffix: null });
  });

  it("adds +n for chapters", () => {
    const r = rec("r1", { files: ["/a/GX010024.MP4", "/a/GX020024.MP4"] });
    const c = cam("Cam 1", [r]);
    expect(recordingLabel(r, c, project({ cameras: [c] })).name).toBe("GX010024 +1");
  });

  it("does not suffix the same stem on a different camera", () => {
    const r1 = rec("r1", { files: ["/a/Cam 1/GX010024.MP4"] });
    const r2 = rec("r2", { files: ["/a/Cam 2/GX010024.MP4"] });
    const c1 = cam("Cam 1", [r1]);
    const c2 = cam("Cam 2", [r2]);
    const p = project({ cameras: [c1, c2] });
    expect(recordingLabel(r1, c1, p).suffix).toBeNull();
    expect(recordingLabel(r2, c2, p).suffix).toBeNull();
  });

  it("suffixes the parent folder for same-stem duplicates within a camera", () => {
    const r1 = rec("r1", { files: ["/a/Card A/GX010001.MP4"] });
    const r2 = rec("r2", { files: ["/a/Card B/GX010001.MP4"] });
    const r3 = rec("r3", { files: ["/a/Card B/GX010002.MP4"] });
    const c = cam("Cam 1", [r1, r2, r3]);
    const p = project({ cameras: [c] });
    expect(recordingLabel(r1, c, p)).toEqual({ name: "GX010001", suffix: "Card A" });
    expect(recordingLabel(r2, c, p)).toEqual({ name: "GX010001", suffix: "Card B" });
    expect(recordingLabel(r3, c, p).suffix).toBeNull();
  });

  it("adds parent folders until the labels differ (two cards, same DCIM/100GOPRO)", () => {
    const r1 = rec("r1", { files: ["/a/Card A/DCIM/100GOPRO/GX010001.MP4"] });
    const r2 = rec("r2", { files: ["/a/Card B/DCIM/100GOPRO/GX010001.MP4"] });
    const c = cam("Cam 1", [r1, r2]);
    const p = project({ cameras: [c] });
    expect(recordingLabel(r1, c, p).suffix).toBe("Card A/DCIM/100GOPRO");
    expect(recordingLabel(r2, c, p).suffix).toBe("Card B/DCIM/100GOPRO");
  });

  it("falls back to an ordinal by clock start when the paths are identical, never null", () => {
    const r1 = rec("r1", { files: ["/a/GX010001.MP4"] });
    const r2 = rec("r2", { files: ["/a/GX010001.MP4"] });
    const c = cam("Cam 1", [r1, r2]);
    const p = project({ cameras: [c], sync: { r1: { ...sync("ok"), offset_s: 500 }, r2: { ...sync("ok"), offset_s: 10 } } });
    expect(recordingLabel(r2, c, p).suffix).toBe("1st");
    expect(recordingLabel(r1, c, p).suffix).toBe("2nd");
  });

  it("compares stems case-insensitively", () => {
    const r1 = rec("r1", { files: ["/a/Card A/gx010001.mp4"] });
    const r2 = rec("r2", { files: ["/a/Card B/GX010001.MP4"] });
    const c = cam("Cam 1", [r1, r2]);
    expect(recordingLabel(r1, c).suffix).toBe("Card A");
  });
});

it("a repeat's number has the right ending", () => {
  const rs = Array.from({ length: 23 }, (_, i) => rec(`r${String(i).padStart(2, "0")}`, { files: ["GX010024.MP4"] }));
  const c = cam("Cam 1", rs);
  const n = (i: number) => recordingLabel(rs[i - 1], c).suffix;
  expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23].map(n)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd"]);
});
