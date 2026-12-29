import { beforeEach, describe, expect, it, vi } from "vitest";
import { colourApi } from "../api/client";
import type { ColourSettings, Grade } from "../api/types";
import { cam, rec } from "../test/fixtures";
import { colourSummary, copiedGrade, copyGrade, Drafts, NEW_GRADE, oneColour, plainGrade, resetTool, sameGrade, STUCK_MS, switchTool, used, withColour, withWheel } from "./grading";
import { quiet } from "../test/quiet";
import * as live from "./liveColour";

const graded: Grade = { ...NEW_GRADE, exposure: 0.5, wheels: { shadows: { x: 0.1, y: 0, level: 0 } } };

describe("a grade's tools", () => {
  it("a tool is in use once it does something", () => {
    expect([used(graded, "light"), used(graded, "wheels"), used(graded, "curves"), used(graded, "colours")]).toEqual([true, true, false, false]);
    expect(plainGrade(NEW_GRADE)).toBe(true);
    expect(plainGrade(graded)).toBe(false);
  });
  it("reset puts one tool back as new, and on; the others stay", () => {
    const g = resetTool(switchTool(graded, "light", false), "light");
    expect(g.exposure).toBe(0);
    expect(g.off).toEqual([]);
    expect(g.wheels).toEqual(graded.wheels);
  });
  it("turning a tool off twice lists it once, and on again keeps its numbers", () => {
    const off = switchTool(switchTool(graded, "light", false), "light", false);
    expect(off.off).toEqual(["light"]);
    expect(sameGrade(switchTool(off, "light", true), graded)).toBe(true);
  });
  it("a wheel or color that does nothing isn't kept", () => {
    expect(withWheel(graded, "shadows", { x: 0, y: 0, level: 0 }).wheels).toEqual({});
    expect(withColour(graded, "red", oneColour(27.7)).colours).toEqual({});
    expect(withColour(graded, "red", { ...oneColour(27.7), shade: 5 }).colours.red?.shade).toBe(5);
  });
  it("is the same grade whatever order its parts were written in", () => {
    expect(sameGrade({ a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 })).toBe(true);
  });
  it("copies to another camera or project; nonsense is nothing copied", () => {
    copyGrade(graded);
    expect(sameGrade(copiedGrade(), graded)).toBe(true);
    for (const kept of ["[1]", "{}", '{"name":"Ana"}', '{"exposure":"high"}', '{"areas":{}}', '{"wheels":{"shadows":3}}', '{"off":null}']) {
      localStorage.setItem("boothsync:grade", kept);
      expect(copiedGrade(), kept).toBeNull();
    }
    // one copied by an app that had fewer tools still pastes
    localStorage.setItem("boothsync:grade", '{"exposure":0.5}');
    expect(copiedGrade()).toEqual({ ...NEW_GRADE, exposure: 0.5 });
  });
});

describe("Export's line about the color", () => {
  const project = { cameras: [cam("GOPRO 1", [rec("r1")], "c1")] };
  const view = (over: Partial<ColourSettings> = {}) =>
    ({ cameras: [], looks: [{ name: "warm", label: "Warm" }], look: { name: "natural", strength: 100 }, files: [], grade: { all: NEW_GRADE, cameras: {}, looks: {} }, ...over }) as unknown as ColourSettings;
  it("says what was done", () => {
    expect(colourSummary(null, false, project)).toBe("As it was filmed");
    expect(colourSummary(view(), true, project)).toBe("Cameras matched");
    expect(colourSummary(view({ look: { name: "warm", strength: 50 }, grade: { all: graded, cameras: {}, looks: {} } }), true, project)).toBe("Cameras matched, graded, Warm look");
  });
  it("a camera that has to be asked about comes first", () => {
    expect(colourSummary(view({ cameras: [{ camera_id: "c1", ask: "log" }] as never }), true, project)).toBe("Check how GOPRO 1 was filmed");
  });
});

describe("drawing a grade that isn't saved", () => {
  const table = () => new Uint8Array(20 + 8 * 8).fill(0).map((v, i) => (i === 0 ? 2 : v)).buffer as ArrayBuffer;
  beforeEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '<div class="video-grid program"><div class="tile on-air" data-testid="tile-c1"><video></video><canvas class="colour-canvas" data-draft="r1:preview"></canvas></div></div>';
  });
  it("a drag never queues up: one request at a time, then only the newest", async () => {
    const waiting: ((b: ArrayBuffer) => void)[] = [];
    const draft = vi.spyOn(colourApi, "draft").mockImplementation(() => new Promise((done) => waiting.push(done)));
    const set = vi.spyOn(live, "setDraft").mockImplementation(() => {});
    const d = new Drafts("p1");
    for (const exposure of [0.1, 0.2, 0.3]) d.ask({ camera_id: null, grade: { ...NEW_GRADE, exposure } });
    expect(draft).toHaveBeenCalledTimes(1);
    waiting[0](table());
    await vi.waitFor(() => expect(draft).toHaveBeenCalledTimes(2));
    expect(draft.mock.calls[1][1]).toMatchObject({ rec_id: "r1", of: "preview", grade: { exposure: 0.3 } });
    waiting[1](table());
    await vi.waitFor(() => expect(set).toHaveBeenCalledTimes(2));
  });
  it("one that comes back after the drag was over is not drawn", async () => {
    let done = (_: ArrayBuffer) => {};
    vi.spyOn(colourApi, "draft").mockImplementation(() => new Promise((r) => (done = r)));
    const set = vi.spyOn(live, "setDraft").mockImplementation(() => {});
    const d = new Drafts("p1");
    d.ask({ camera_id: null, grade: graded });
    d.clear();
    done(table());
    await quiet();
    expect(set).not.toHaveBeenCalled();
  });
  it("letting go stops one that is stuck, so the next is asked for at once", async () => {
    const stuck: AbortSignal[] = [];
    const draft = vi.spyOn(colourApi, "draft").mockImplementation((_id, _d, signal) => {
      stuck.push(signal!);
      return new Promise((_done, fail) => signal!.addEventListener("abort", () => fail(new Error("aborted"))));
    });
    const d = new Drafts("p1");
    d.ask({ camera_id: null, grade: graded });
    d.clear();
    expect(stuck[0].aborted).toBe(true);
    d.ask({ camera_id: null, grade: graded });
    await vi.waitFor(() => expect(draft).toHaveBeenCalledTimes(2));
    d.clear();
  });
  it("one that has been out too long gives way to a newer one", async () => {
    vi.useFakeTimers();
    try {
      const draft = vi.spyOn(colourApi, "draft").mockImplementation((_id, _d, signal) => new Promise((_done, fail) => signal!.addEventListener("abort", () => fail(new Error("aborted")))));
      const d = new Drafts("p1");
      d.ask({ camera_id: null, grade: graded });
      d.ask({ camera_id: null, grade: { ...graded, exposure: 1 } });
      await vi.advanceTimersByTimeAsync(STUCK_MS - 1);
      expect(draft).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(draft).toHaveBeenCalledTimes(2);
      expect(draft.mock.calls[1][1].grade).toMatchObject({ exposure: 1 });
      // nothing newer waiting: it is left to finish, until there is
      await vi.advanceTimersByTimeAsync(STUCK_MS);
      expect(draft).toHaveBeenCalledTimes(2);
      d.ask({ camera_id: null, grade: { ...graded, exposure: 2 } });
      await vi.advanceTimersByTimeAsync(0);
      expect(draft).toHaveBeenCalledTimes(3);
      d.clear();
    } finally {
      vi.useRealTimers();
    }
  });
});
