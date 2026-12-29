import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { CAMERAS, camRow, DEFAULT_SIZES, defaultHeight, fitRows, foldedRows, laneVars, minPx, rowPx, rowsShown, sanitizeSizes, scaleToSlider, sliderToScale, useLaneSizes, type LaneSizes } from "./laneSizes";
import { flushStorage } from "./storage";

const CAMS = ["a", "b", "c"];
const sizes = (o: Partial<LaneSizes>): LaneSizes => ({ ...DEFAULT_SIZES, ...o });
const total = (s: LaneSizes, rows: ReturnType<typeof rowsShown>) => rows.reduce((n, r) => n + rowPx(s, r), 0);

describe("row heights", () => {
  it("the defaults set nothing for the fixed rows, so tokens.css stays the source", () => {
    expect(laneVars(DEFAULT_SIZES)).toEqual({});
  });
  it("each row has its own height; one camera's never changes another's", () => {
    expect(laneVars(sizes({ rows: { cuts: 64, "cam:b": 50 } }), CAMS)).toEqual({ "--edit-lane-h": "64px", "--cam-h-0": "28px", "--cam-h-1": "50px", "--cam-h-2": "28px" });
  });
  it("the shared zoom is over every row, and stops at 20 and 240 px", () => {
    const big = sizes({ scale: 4, rows: { music: 100 } });
    expect(rowPx(big, "songs")).toBe(112);
    expect(rowPx(big, "music")).toBe(240);
    expect(rowPx(sizes({ scale: 0.5 }), "motion")).toBe(20);
  });
  it("a folded row is 20 px whatever its height, and keeps it for later", () => {
    const s = sizes({ rows: { music: 90 }, folded: ["music"] });
    expect(rowPx(s, "music")).toBe(20);
    expect(rowPx({ ...s, folded: [] }, "music")).toBe(90);
  });
  it("the slider's place and the zoom are one scale", () => {
    for (const s of [0.5, 1, 2.3, 4]) expect(sliderToScale(scaleToSlider(s))).toBeCloseTo(s, 6);
    expect(scaleToSlider(0.5)).toBe(0);
    expect(scaleToSlider(4)).toBeCloseTo(100, 6);
  });
  it("stored sizes are made safe", () => {
    expect(sanitizeSizes({ scale: 99, rows: { music: -3, bogus: 2, "cam:a": 40 }, folded: ["cuts", "cuts", "nope", CAMERAS, 4], headW: 5 })).toEqual({ scale: 4, rows: { music: 5, "cam:a": 40 }, folded: ["cuts", CAMERAS], headW: 160 });
    expect(sanitizeSizes("nope")).toEqual(DEFAULT_SIZES);
  });
});

describe("a row whose name needs more lines", () => {
  const s = { ...DEFAULT_SIZES, floor: { [camRow("a")]: 67 } };
  it("is never shorter than its name, but folds; other rows are as they were", () => {
    expect(rowPx(s, camRow("a"))).toBe(67);
    expect(rowPx({ ...s, scale: 0.5 }, camRow("a"))).toBe(67);
    expect(rowPx({ ...s, folded: [camRow("a")] }, camRow("a"))).toBe(20);
    expect(rowPx(s, camRow("b"))).toBe(rowPx(DEFAULT_SIZES, camRow("b")));
    expect(minPx(s, camRow("a"))).toBe(67);
    expect(minPx(s, "music")).toBe(20);
  });
  it("counts in the timeline's own height", () => {
    expect(defaultHeight(["a"], false, false, true, false, s.floor)).toBe(defaultHeight(["a"], false, false) + 67 - 28);
  });
});

describe("the Room row", () => {
  it("starts folded, under the music, only when the project has room sound", () => {
    expect(rowsShown(DEFAULT_SIZES, ["a"], true, false, true, true)).toEqual(["songs", "sections", "music", "room", "cuts", camRow("a")]);
    expect(rowsShown(DEFAULT_SIZES, ["a"], true, false)).not.toContain("room");
    expect(rowPx(DEFAULT_SIZES, "room")).toBe(20);
    expect(foldedRows(DEFAULT_SIZES, true)).toEqual(["room"]);
    expect(foldedRows(DEFAULT_SIZES, false)).toEqual([]);
    expect(defaultHeight(["a"], false, false, true, true)).toBe(defaultHeight(["a"], false, false) + 20);
  });
  it("opens, folds again and stays as it was left", () => {
    localStorage.clear();
    const h = renderHook(() => useLaneSizes("room-row"));
    act(() => h.result.current.toggleFold("room"));
    expect(rowPx(h.result.current.sizes, "room")).toBe(40);
    expect(laneVars(h.result.current.sizes)).toEqual({ "--room-lane-h": "40px" });
    expect(sanitizeSizes(JSON.parse(JSON.stringify(h.result.current.sizes)))).toEqual(h.result.current.sizes);
    act(() => h.result.current.toggleFold("room"));
    expect(rowPx(h.result.current.sizes, "room")).toBe(20);
  });
});

describe("fit all rows", () => {
  const rows = rowsShown(DEFAULT_SIZES, CAMS, true, true);
  it.each([230, 292, 401, 700])("the rows fill %i px exactly", (room) => {
    expect(total(fitRows(DEFAULT_SIZES, rows, room), rows)).toBe(room);
  });
  it("folded rows stay folded and the open ones share the rest", () => {
    const s = sizes({ folded: ["music", "songs"] });
    const next = fitRows(s, rows, 300);
    expect(total(next, rows)).toBe(300);
    expect(rowPx(next, "music")).toBe(20);
  });
  it("cameras folded together are not among the rows", () => {
    const s = sizes({ folded: [CAMERAS] });
    expect(rowsShown(s, CAMS, true, false)).toEqual(["songs", "sections", "music", "cuts"]);
    // one camera has no group line to fold
    expect(rowsShown(s, ["a"], false, false)).toEqual(["songs", "sections", "music", camRow("a")]);
  });
  it("the timeline's own height counts every row as designed, its ruler and the cameras' line", () => {
    expect(defaultHeight(CAMS, true, true)).toBe(24 + 20 + 28 + 24 + 56 + 32 + 24 + 3 * 28);
    expect(defaultHeight(["a"], false, false)).toBe(24 + 28 + 24 + 56 + 28);
  });
});

describe("useLaneSizes", () => {
  beforeEach(() => localStorage.clear());
  it("keeps each project's rows apart, and finds them again", () => {
    const h = renderHook(({ id }) => useLaneSizes(id), { initialProps: { id: "p1" } });
    act(() => h.result.current.setRow("music", 90));
    act(() => h.result.current.toggleFold("cuts"));
    flushStorage();
    h.rerender({ id: "p2" });
    expect(h.result.current.sizes).toEqual(DEFAULT_SIZES);
    h.rerender({ id: "p1" });
    expect(rowPx(h.result.current.sizes, "music")).toBe(90);
    expect(h.result.current.sizes.folded).toEqual(["cuts"]);
  });
  it("reset opens every row at its default and leaves the names' column alone", () => {
    const h = renderHook(() => useLaneSizes("p1"));
    act(() => {
      h.result.current.setHeadW(200);
      h.result.current.setScale(2);
      h.result.current.setRow("music", 90);
      h.result.current.toggleFold(CAMERAS);
    });
    act(() => h.result.current.resetRows());
    expect(h.result.current.sizes).toEqual({ ...DEFAULT_SIZES, folded: ["room"], headW: 200 });
    expect(foldedRows(h.result.current.sizes, true)).toEqual([]); // Room too, which starts folded
  });
});
