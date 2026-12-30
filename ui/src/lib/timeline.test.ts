// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { cam, job, project, rec, sync } from "../test/fixtures";
import type { SyncResult } from "../api/types";
import { toMaster } from "./syncMap";
import {
  activeBlock,
  frameTicks,
  gateText,
  signedTimecode,
  syncReadout,
  wheelPixels,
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
  smallTicks,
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
    expect(tickStep(2500, 344)).toBe(600); // a narrow timeline: 10 min
    expect(tickStep(1000000, 1000)).toBe(1800); // never coarser than 30 min
  });

  it("lists every multiple of the step inside the view", () => {
    expect(tickTimes({ start: 3, end: 21 }, 5)).toEqual([5, 10, 15, 20]);
    expect(tickTimes({ start: -12, end: 1 }, 5)).toEqual([-10, -5, 0]);
  });

  it("small ticks stand between the times, never under one", () => {
    expect(smallTicks({ start: 0, end: 20 }, 10)).toEqual([2, 4, 6, 8, 12, 14, 16, 18]);
    expect(smallTicks({ start: -2, end: 2 }, 2)).toEqual([-1, 1]);
    expect(smallTicks({ start: 0, end: 60 }, 60)).toEqual([15, 30, 45]);
  });

  it("labels whole minutes as M:SS and hours as H:MM:SS", () => {
    expect(tickLabel(300)).toBe("5:00");
    expect(tickLabel(5)).toBe("0:05");
    expect(tickLabel(3900)).toBe("1:05:00");
    expect(tickLabel(-60)).toBe("−1:00");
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

  it("carries the first open warn reason on the block and a visible note on the lane, the folder when a name repeats in a camera", () => {
    const reasons = [
      { code: "placed_by_clock", short: "Placed by camera clock", detail: "", level: "info" },
      { code: "low_agreement", short: "Weak match", detail: "Only 3 of 9.", level: "warn" },
    ] as const;
    const q = project({
      cameras: [cam("Cam 1", [rec("a", { files: ["/x/A/GX010001.MP4"] }), rec("b", { files: ["/x/B/GX010001.MP4"] })], "c1")],
      sync: { a: fitted({ status: "needs_review", reasons: [...reasons] }), b: fitted({}) },
    });
    const l = laneData(q, [])[0];
    expect(l.blocks.find((b) => b.recId === "a")).toMatchObject({ reason: "Weak match", suffix: "A", name: "GX010001" });
    expect(l.blocks.find((b) => b.recId === "b")?.reason).toBeNull();
    // a result that is fine (or decided) never carries a reason on its block
    expect(l.note).toEqual({ text: "GX010001 (A): Weak match", more: 0 });
  });

  it("names the recording behind the badge in the lane note, +N more, and keeps decided rows quiet", () => {
    const w = (short: string) => [{ code: "low_agreement", short, detail: "", level: "warn" }] as const;
    const q = project({
      cameras: [cam("Cam 1", [rec("a", { files: ["/x/GX01.MP4"] }), rec("b", { files: ["/x/GX02.MP4"] }), rec("c", { files: ["/x/GX03.MP4"] })], "c1")],
      sync: {
        a: fitted({ status: "needs_review", reasons: [...w("Weak match")] }),
        b: { ...sync("manual_required", 0), reasons: [...w("No usable audio")] },
        c: fitted({ status: "ok", decision_rev: 1, reasons: [...w("Old doubt")] }),
      },
    });
    const l = laneData(q, [])[0];
    expect(l.note).toEqual({ text: "GX02: No usable audio", more: 1 });
    expect(l.blocks.find((x) => x.recId === "c")?.reason).toBeNull();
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

  it("set by hand shows as its own badge and edge status (never looks like an automatic ok)", () => {
    const q = project({ cameras: [cam("Cam 5", [rec("r9")], "c5")], sync: { r9: fitted({ status: "manual" }) } });
    const l = laneData(q, [])[0];
    expect(l.badge).toBe("manual");
    expect(l.blocks[0].status).toBe("manual");
  });

  it("carries the latest proxy job status per block", () => {
    const l = laneData(p, [job("j9", { kind: "proxy", target: "r1", status: "running" })]);
    expect(l[0].blocks[0].proxyJob).toBe("running");
    expect(l[1].blocks[0].proxyJob).toBeNull();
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

  it("block geometry in px", () => {
    const g = blockGeometry({ start: 100, end: 200 }, { start: 0, end: 1000 }, 1000);
    expect(g).toEqual({ left: 100, width: 100 });
  });

  it("finds the block under the playhead", () => {
    const lanes = laneData(p, []);
    expect(activeBlock(lanes[1].blocks, 500)?.recId).toBe("r2");
    expect(activeBlock(lanes[1].blocks, 1050)).toBeNull(); // battery-swap gap
    expect(activeBlock(lanes[1].blocks, 1200)?.recId).toBe("r3");
  });

  it("coverage edges are the real block edges plus the master's ends, sorted", () => {
    const lanes = laneData(p, []);
    const edges = coverageEdges(lanes, 1896);
    expect(edges[0]).toBeCloseTo(-64.68); // Cam 1 starts before the master
    expect(edges).toContain(0);
    expect(edges).toContain(1896);
    expect(edges[edges.length - 1]).toBeCloseTo(toMaster(c1, 1980)); // and runs past it
    expect(edges).toEqual([...edges].sort((a, b) => a - b));
    expect(nextEdge(edges, 12, 1)).toBeCloseTo(toMaster(c2a, 1000));
    expect(nextEdge(edges, 12, -1)).toBe(0);
    expect(nextEdge(edges, edges[0], -1)).toBeNull();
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

describe("frame ticks at deep zoom", () => {
  it("none above 10 s of view", () => {
    expect(frameTicks({ start: 0, end: 11 }, 1000, FPS)).toBeNull();
  });
  it("a gridline per frame and drop-frame ;FF labels at least 72 px apart", () => {
    const f = frameTicks({ start: 0, end: 2 }, 1000, FPS)!; // 16.7 px per frame
    expect(f.lines.length).toBe(60); // frames 0..59 inside 0..2 s
    expect(f.lines[1]).toBeCloseTo(1001 / 30000);
    // labels every 5 frames (83 px)
    expect(f.labels[0]).toEqual({ t: 0, text: ";00" });
    expect(f.labels[1].text).toBe(";05");
    expect(f.labels[1].t).toBeCloseTo(5 * (1001 / 30000));
  });
  it("labels coarser when frames are tight", () => {
    const f = frameTicks({ start: 0, end: 6 }, 1000, FPS)!; // 5.6 px per frame: every 15th frame
    expect(f.labels[1].text).toBe(";15");
    expect(frameTicks({ start: 0, end: 10 }, 700, FPS)!.labels).toEqual([]); // whole seconds: the ruler's own M:SS
  });
});

describe("signed timecode", () => {
  it("adds a true minus before the master starts", () => {
    expect(signedTimecode(-64.68, FPS)).toMatch(/^−00:01:04;/);
    expect(signedTimecode(0, FPS)).toBe("00:00:00;00");
    const f = FPS.den / FPS.num;
    expect(signedTimecode(-f, FPS)).toBe("−00:00:00;01"); // one frame before, however the seconds round
    expect(signedTimecode(-0.9 * f, FPS)).toBe("−00:00:00;01"); // never "−00:00:00;00"
  });
});

describe("sync readout", () => {
  it("where the camera starts and how sure, in plain words", () => {
    const s = fitted({ offset_s: -64.68, drift_ppm: -17.84, nudge_s: 2 * (1001 / 30000), confidence: 0.951 });
    expect(syncReadout(s)).toBe("Starts 1:05 before the music · 95% sure");
    expect(syncReadout(fitted({ offset_s: 3725.5, drift_ppm: 0, confidence: 1 }))).toBe("Starts 1:02:06 after the music · 100% sure");
  });
});

describe("soft gate copy", () => {
  it("counts each status on its own", () => {
    expect(gateText({ needs_review: 1, manual_required: 1, failed: 0 })).toBe("1 needs a look · 1 needs lining up");
    expect(gateText({ needs_review: 2, manual_required: 0, failed: 3 })).toBe("2 need a look · 3 syncs failed");
    expect(gateText({ needs_review: 0, manual_required: 0, failed: 1 })).toBe("1 sync failed");
    expect(gateText({ needs_review: 0, manual_required: 0, failed: 0 })).toBe("");
  });
});

describe("wheel deltas", () => {
  it("normalises line and page deltas to px", () => {
    expect(wheelPixels(3, 0, 800)).toBe(3);
    expect(wheelPixels(3, 1, 800)).toBe(48);
    expect(wheelPixels(1, 2, 800)).toBe(800);
  });
});

describe("a camera with no footage", () => {
  it("gets no lane (no video tile, no summary dot): its only import failed", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1")], "c1"), cam("Broken Card", [], "c3")], sync: { r1: sync("ok") } });
    expect(laneData(p, []).map((l) => l.camera.id)).toEqual(["c1"]);
  });
});
