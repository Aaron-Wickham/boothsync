import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Shot } from "../api/types";
import { cam, project, rec } from "../test/fixtures";
import EditLane from "./EditLane";
import { isDense } from "./DenseCuts";
import { shotSelection } from "../lib/editSelection";

const shot = (i: number, len: number): Shot => ({
  start: i * len, end: (i + 1) * len, camera_id: i % 2 ? "c2" : "c1", recording_id: i % 2 ? "r2" : "r1", locked: false, part_id: null, cut: "beat", alive: 0.5, flags: [], effects: [],
});
const P = project({ cameras: [cam("Cam 1", [rec("r1")], "c1"), cam("Cam 2", [rec("r2")], "c2")] });

function lane(n: number, selected: number | null = null, onShotMenu = vi.fn()) {
  const shots = Array.from({ length: n }, (_, i) => shot(i, 4));
  const sel = selected === null ? null : shotSelection(shots[selected]);
  render(
    <EditLane
      shots={shots}
      project={P}
      blocks={{}}
      view={{ start: 0, end: n * 4 }}
      widthPx={1000}
      masterDuration={n * 4}
      selection={sel}
      unsure={[]}
      beatPeriod={0.5}
      note={null}
      onSelect={vi.fn()}
      onShotMenu={onShotMenu}
      onSeek={vi.fn()}
      onDragActive={vi.fn()}
      onPan={vi.fn()}
    />,
  );
  return { shots, onShotMenu };
}

describe("far zoom: cuts drawn, not mounted (audit U4)", () => {
  it("is dense only past 60 cuts in view under 8 px each", () => {
    expect(isDense(60, 100)).toBe(false);
    expect(isDense(200, 1000)).toBe(true);
    expect(isDense(200, 4000)).toBe(false);
  });

  it("a set's worth of cuts at fit mounts only the tab stop and the selection; the rest are one canvas", () => {
    lane(600, 300);
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAccessibleName(/^Cut 301, .*selected\.$/);
    expect(buttons[0]).toHaveAttribute("tabindex", "0"); // the keyboard still reaches the selected cut
    expect(screen.getByTestId("edit-lane")).toHaveAttribute("data-dense", "true");
    expect(document.querySelector("canvas.dense-cuts")).not.toBeNull();
  });

  it("a right-click on a drawn cut opens its menu", () => {
    const { shots, onShotMenu } = lane(600);
    const el = screen.getByTestId("edit-lane");
    el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 40, right: 1000, bottom: 40 }) as DOMRect;
    fireEvent.contextMenu(el, { clientX: 500, clientY: 10 }); // 500 px of 1000 = 1200 s = cut 301
    expect(onShotMenu).toHaveBeenCalledWith(shots[300], 500, 10);
  });

  it("a few cuts stay buttons", () => {
    lane(20);
    expect(screen.getAllByRole("button")).toHaveLength(20);
  });
});

// ---- far zoom: a "continue" piece joins its cut with no seam, a Motion style is a dot at the top ----
import { DenseShots, DenseWedges } from "./DenseCuts";

describe("far zoom: continue pieces and Motion style marks", () => {
  /** a 2D context that records the rectangles filled */
  const recorder = () => {
    const rects: number[][] = [];
    const ctx = { setTransform() {}, clearRect() {}, fillRect: (...r: number[]) => rects.push(r), beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {}, fillStyle: "", globalAlpha: 1 };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    return rects;
  };

  it("leaves a 1px seam between cuts, none before a piece that continues the cut", () => {
    const rects = recorder();
    const { unmount } = render(<div style={{ height: 40 }}><DenseShots widthPx={100} shots={[{ left: 0, width: 6, color: "red", locked: false }, { left: 6, width: 6, color: "red", locked: false, joined: true }, { left: 12, width: 6, color: "red", locked: false }]} /></div>);
    // per cut: base, tint, edge
    expect(rects).toHaveLength(9);
    expect(rects[0][2]).toBe(5);
    expect(rects[3][2]).toBe(6);
    unmount();
    vi.restoreAllMocks();
  });

  it("draws a dot over a wedge whose Motion has a style", () => {
    const rects = recorder();
    render(<div><DenseWedges widthPx={100} wedges={[{ left: 0, width: 6, styled: true, pieces: [] }, { left: 6, width: 6, pieces: [] }]} /></div>);
    expect(rects).toEqual([[2, 1, 2, 2]]);
    vi.restoreAllMocks();
  });
});

import { isSkyline, skyline } from "./DenseCuts";

describe("skyline (the whole set, where single cuts can't be read)", () => {
  it("takes over only when cuts average under 3 px", () => {
    expect(isSkyline(Array.from({ length: 100 }, () => ({ width: 2 })))).toBe(true);
    expect(isSkyline(Array.from({ length: 100 }, () => ({ width: 5 })))).toBe(false);
    expect(isSkyline([{ width: 1 }])).toBe(false);
  });

  it("a column is as tall as the cutting is fast there, split by camera share", () => {
    // 0–10 px: one long shot on A. 10–20 px: four quick cuts, A B A B.
    const shots = [
      { left: 0, width: 10, color: "A" },
      { left: 10, width: 2.5, color: "A" },
      { left: 12.5, width: 2.5, color: "B" },
      { left: 15, width: 2.5, color: "A" },
      { left: 17.5, width: 2.5, color: "B" },
    ];
    const cols = skyline(shots, 20, 10);
    expect(cols).toHaveLength(2);
    expect(cols[1].pace).toBe(1); // the fastest column fills the row
    expect(cols[0].pace).toBe(0.25);
    expect(cols[0].shares).toEqual([["A", 1]]);
    expect(Object.fromEntries(cols[1].shares)).toEqual({ A: 0.5, B: 0.5 });
  });

  it("a column inside one long shot still shows, low; a column past the cuts is empty", () => {
    const cols = skyline([{ left: 0, width: 30, color: "A" }, { left: 30, width: 2, color: "B" }, { left: 32, width: 2, color: "A" }], 50, 10);
    expect(cols[1].pace).toBeGreaterThan(0);
    expect(cols[1].pace).toBeLessThan(cols[3].pace);
    expect(cols[4].shares).toEqual([]);
  });
});
