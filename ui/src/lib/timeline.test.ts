import { afterEach, describe, expect, it, vi } from "vitest";
import { cam, job, project, rec, sync } from "../test/fixtures";
import type { SyncResult } from "../api/types";
import { toMaster } from "./syncMap";
import {
  activeBlock,
  blockGeometry,
  clampView,
  coverageEdges,
  cropGuide,
  followView,
  gridLayout,
  laneData,
  minSpan,
  nextEdge,
  panBy,
  parseAspect,
  sliderToSpan,
  spanToSlider,
  throttle,
  tickLabel,
  tickStep,
  tickTimes,
  timeToX,
  timelineExtent,
  xToTime,
  zoomAt,
} from "./timeline";

const fitted = (over: Partial<SyncResult>): SyncResult => ({ ...sync("ok", 0.97), ...over });
const FPS = { num: 30000, den: 1001 };

describe("time <-> px", () => {
  it("maps both ways", () => {
    const v = { start: 100, end: 200 };
    expect(timeToX(150, v, 1000)).toBe(500);
    expect(xToTime(250, v, 1000)).toBe(125);
  });
});

describe("zoom and pan", () => {
  const extent = { start: -60, end: 1900 };

  it("zooms around the anchor: the anchor stays under the pointer", () => {
    const v = { start: 0, end: 1000 };
    const anchor = 250;
    const z = zoomAt(v, 2, anchor, extent, 0.1);
    expect(z.end - z.start).toBeCloseTo(500);
    // anchor fraction kept: 0.25 before and after
    expect((anchor - z.start) / (z.end - z.start)).toBeCloseTo(0.25);
  });

  it("never zooms in past the minimum span (1 frame ≈ 8 px)", () => {
    const min = minSpan(800, FPS);
    expect(min).toBeCloseTo((800 / 8) * (1001 / 30000));
    const z = zoomAt({ start: 0, end: 4 }, 1000, 2, extent, min);
    expect(z.end - z.start).toBeCloseTo(min);
  });

  it("never zooms out past the whole set", () => {
    const z = zoomAt({ start: 0, end: 1000 }, 0.01, 500, extent, 0.1);
    expect(z).toEqual(extent);
  });

  it("pans and stays inside the extent", () => {
    expect(panBy({ start: 0, end: 100 }, 50, extent)).toEqual({ start: 50, end: 150 });
    expect(panBy({ start: 0, end: 100 }, -500, extent)).toEqual({ start: -60, end: 40 });
    expect(panBy({ start: 1700, end: 1800 }, 500, extent)).toEqual({ start: 1800, end: 1900 });
  });

  it("clampView keeps the span when it can", () => {
    expect(clampView({ start: -100, end: 0 }, extent)).toEqual({ start: -60, end: 40 });
    expect(clampView({ start: -1000, end: 5000 }, extent)).toEqual(extent);
  });

  it("slider position maps spans on a log scale, both ways", () => {
    const max = 2000;
    const min = 2;
    expect(spanToSlider(max, min, max)).toBe(0);
    expect(spanToSlider(min, min, max)).toBe(1000);
    expect(sliderToSpan(500, min, max)).toBeCloseTo(Math.sqrt(min * max));
    // one slider step is 0.7% of span
    expect(Math.abs(sliderToSpan(spanToSlider(300, min, max), min, max) / 300 - 1)).toBeLessThan(0.01);
  });
});

describe("ruler ticks", () => {
  it("picks the smallest step with enough room between labels", () => {
    expect(tickStep(10, 1000)).toBe(1); // 100 px per second
    expect(tickStep(60, 1000)).toBe(5);
    expect(tickStep(120, 1000)).toBe(10);
    expect(tickStep(600, 1000)).toBe(60);
    expect(tickStep(1900, 1000)).toBe(300);
    expect(tickStep(100000, 1000)).toBe(300); // never coarser than 5 min
  });

  it("lists every multiple of the step inside the view", () => {
    expect(tickTimes({ start: 3, end: 21 }, 5)).toEqual([5, 10, 15, 20]);
    expect(tickTimes({ start: -12, end: 1 }, 5)).toEqual([-10, -5, 0]);
  });

  it("labels whole minutes as M:SS and hours as H:MM:SS", () => {
    expect(tickLabel(300)).toBe("5:00");
    expect(tickLabel(5)).toBe("0:05");
    expect(tickLabel(3900)).toBe("1:05:00");
    expect(tickLabel(-60)).toBe("-1:00");
  });
});

describe("lanes and coverage blocks", () => {
  const c1 = fitted({ offset_s: -64.68, drift_ppm: -17.8 });
  const c2a = fitted({ offset_s: 12, drift_ppm: 25.9, status: "needs_review" });
  const c2b = fitted({ offset_s: 1100, drift_ppm: 25.9 });
  const p = project({
    cameras: [
      cam("Cam 1", [rec("r1", { files: ["/x/GX010021.MP4"], duration_s: 1980 })], "c1"),
      cam(
        "Cam 2",
        [
          rec("r2", { files: ["/x/GX010044.MP4", "/x/GX020044.MP4"], duration_s: 1000 }),
          rec("r3", { files: ["/x/GX040044.MP4"], duration_s: 700, offline: true }),
        ],
        "c2",
      ),
      cam("Cam 3", [rec("r4", { files: ["/x/GX010051.MP4"] }), rec("r5", { files: ["/x/GX020051.MP4"] })], "c3"),
    ],
    sync: { r1: c1, r2: c2a, r3: c2b, r4: sync("manual_required", 0) },
  });

  it("places one block per positioned recording at toMaster(sync, 0)..toMaster(sync, duration)", () => {
    const lanes = laneData(p, []);
    expect(lanes.map((l) => l.blocks.length)).toEqual([1, 2, 0]);
    const b = lanes[0].blocks[0];
    expect(b.start).toBeCloseTo(toMaster(c1, 0));
    expect(b.end).toBeCloseTo(toMaster(c1, 1980));
    expect(b.name).toBe("GX010021");
    expect(b.chapters).toBe(1);
    expect(lanes[1].blocks[0].chapters).toBe(2);
    expect(lanes[1].blocks[1].offline).toBe(true);
  });

  it("lists recordings it can't place (pending, needs offset, no result) as not synced", () => {
    const lanes = laneData(p, []);
    expect(lanes[2].unsynced.map((r) => r.id)).toEqual(["r4", "r5"]);
    expect(lanes[0].unsynced).toEqual([]);
  });

  it("gives each lane its most urgent status as the header badge (none when all ok)", () => {
    const lanes = laneData(p, []);
    expect(lanes[0].badge).toBeNull();
    expect(lanes[1].badge).toBe("needs_review");
    expect(lanes[2].badge).toBe("manual_required");
  });

  it("a running sync job shows as running on the block and the header", () => {
    const lanes = laneData(p, [job("j1", { kind: "sync", target: "r1", status: "running" })]);
    expect(lanes[0].blocks[0].status).toBe("running");
    expect(lanes[0].badge).toBe("running");
  });

  it("an offline recording flags the lane offline when nothing is worse", () => {
    const q = project({ cameras: [cam("Cam 4", [rec("r9", { offline: true })], "c4")], sync: { r9: fitted({}) } });
    expect(laneData(q, [])[0].badge).toBe("offline");
  });

  it("extent covers the master and every block", () => {
    const lanes = laneData(p, []);
    const e = timelineExtent(1896, lanes);
    expect(e.start).toBeCloseTo(-64.68);
    expect(e.end).toBeCloseTo(toMaster(c1, 1980));
    expect(timelineExtent(1896, [])).toEqual({ start: 0, end: 1896 });
    expect(timelineExtent(0, [])).toEqual({ start: 0, end: 60 });
  });

  it("block geometry in px; the name shows only above 80 px", () => {
    const g = blockGeometry({ start: 100, end: 200 }, { start: 0, end: 1000 }, 1000);
    expect(g).toEqual({ left: 100, width: 100, showName: true });
    expect(blockGeometry({ start: 100, end: 150 }, { start: 0, end: 1000 }, 1000).showName).toBe(false);
  });

  it("finds the block under the playhead", () => {
    const lanes = laneData(p, []);
    expect(activeBlock(lanes[1].blocks, 500)?.recId).toBe("r2");
    expect(activeBlock(lanes[1].blocks, 1050)).toBeNull(); // battery-swap gap
    expect(activeBlock(lanes[1].blocks, 1200)?.recId).toBe("r3");
  });

  it("coverage edges sorted, inside the master, with prev/next jumps", () => {
    const lanes = laneData(p, []);
    const edges = coverageEdges(lanes, 1896);
    expect(edges[0]).toBe(0);
    expect(edges).toEqual([...edges].sort((a, b) => a - b));
    expect(edges.every((e) => e >= 0 && e <= 1896)).toBe(true);
    expect(edges).toContain(12);
    expect(nextEdge(edges, 12, 1)).toBeCloseTo(toMaster(c2a, 1000));
    expect(nextEdge(edges, 12, -1)).toBe(0);
    expect(nextEdge(edges, 0, -1)).toBeNull();
  });
});

describe("video grid layout", () => {
  it("1–3 cameras in one row, 4 as 2×2, 5 as 3 + 2 with the bottom row centred", () => {
    expect(gridLayout(1)).toEqual({ cols: 1, rows: 1, cells: [{ col: 1 }] });
    expect(gridLayout(2)).toEqual({ cols: 2, rows: 1, cells: [{ col: 1 }, { col: 3 }] });
    expect(gridLayout(3).cols).toBe(3);
    expect(gridLayout(4)).toEqual({ cols: 2, rows: 2, cells: [{ col: 1 }, { col: 3 }, { col: 1 }, { col: 3 }] });
    // grid lines are in half-tile units: each tile spans 2; the 2-tile bottom row starts one unit in
    expect(gridLayout(5)).toEqual({ cols: 3, rows: 2, cells: [{ col: 1 }, { col: 3 }, { col: 5 }, { col: 2 }, { col: 4 }] });
  });
});

describe("auto-follow", () => {
  const extent = { start: 0, end: 1900 };
  it("does nothing while the playhead is in view", () => {
    expect(followView({ start: 100, end: 200 }, 150, extent)).toBeNull();
  });
  it("pages the view so the playhead sits at the left edge once it leaves", () => {
    expect(followView({ start: 100, end: 200 }, 201, extent)).toEqual({ start: 201, end: 301 });
  });
  it("brings it back when it jumps behind the view", () => {
    expect(followView({ start: 100, end: 200 }, 20, extent)).toEqual({ start: 20, end: 120 });
  });
  it("clamps at the end of the set", () => {
    expect(followView({ start: 1700, end: 1800 }, 1850, extent)).toEqual({ start: 1800, end: 1900 });
  });
});

describe("crop guide", () => {
  it("parses aspect labels", () => {
    expect(parseAspect("8:7")).toBeCloseTo(8 / 7);
    expect(parseAspect("16:9")).toBeCloseTo(16 / 9);
    expect(parseAspect("weird")).toBeNull();
  });
  it("draws the 16:9 crop of an 8:7 or 4:3 picture in a 16:9 tile", () => {
    const g = cropGuide(8 / 7, 16 / 9)!;
    expect(g.w).toBeCloseTo((8 / 7 / (16 / 9)) * 100);
    expect(g.h).toBeCloseTo(g.w);
    expect(cropGuide(4 / 3, 16 / 9)!.w).toBeCloseTo(75);
  });
  it("no guide for a picture as wide as the output", () => {
    expect(cropGuide(16 / 9, 16 / 9)).toBeNull();
  });
});

describe("throttle", () => {
  afterEach(() => vi.useRealTimers());
  it("calls at once, then at most every 100 ms with the latest value", () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const t = throttle(fn, 100);
    t.call(1);
    t.call(2);
    t.call(3);
    expect(fn.mock.calls).toEqual([[1]]);
    vi.advanceTimersByTime(100);
    expect(fn.mock.calls).toEqual([[1], [3]]);
    t.call(4);
    t.cancel();
    vi.advanceTimersByTime(200);
    expect(fn.mock.calls).toEqual([[1], [3]]);
  });
});
