// @vitest-environment node
import { describe, expect, it } from "vitest";
import { analysisData } from "../test/analysisFixtures";
import {
  applyOptimistic,
  boundaryDragTarget,
  downbeatTicks,
  dragReadout,
  dropDragTarget,
  edits,
  pushStep,
  rejectionText,
  snapDownbeat,
  snapshot,
  stepDownbeat,
  UNDO_MAX,
  type UndoStack,
} from "./songMapEdit";

const data = analysisData();
const d = (t: number) => data.drops.find((x) => x.t === t)!;
/** downbeat of bar n in the fixture grid (120 BPM from 10 s) */
const bar = (n: number) => 10 + (n - 1) * 2;

describe("deleting a song", () => {
  // songs: 10–1000 and 1000–1990
  const named = (a: string | null, b: string | null) => ({ ...data, songs: data.songs.map((s, i) => ({ ...s, name: i === 0 ? a : i === 1 ? b : s.name })) });
  it("the song that stays keeps its name: the longer one's would win otherwise", () => {
    expect(edits.deleteSong(named("Kept", "Deleted"), 1)!.ops).toEqual([{ op: "merge_songs", t: 1000 }, { op: "rename_song", t: 505, name: "Kept" }]);
  });
  it("the first song joins the next, which keeps its own name", () => {
    expect(edits.deleteSong(named("Deleted", "Kept"), 0)!.ops).toEqual([{ op: "merge_songs", t: 1000 }, { op: "rename_song", t: 1495, name: "Kept" }]);
  });
  it("a song with no name doesn't take the deleted one's; two without need nothing", () => {
    expect(edits.deleteSong(named(null, "Deleted"), 1)!.ops).toEqual([{ op: "merge_songs", t: 1000 }, { op: "rename_song", t: 505, name: null }]);
    expect(edits.deleteSong(named(null, null), 1)!.ops).toEqual([{ op: "merge_songs", t: 1000 }]);
  });
});

describe("snapping", () => {
  it("snaps to the nearest effective downbeat", () => {
    expect(snapDownbeat(data.grid, 411.2)?.t).toBe(412);
    expect(snapDownbeat(data.grid, 410.9)?.t).toBe(410);
    expect(snapDownbeat({ ...data.grid, beats: [] }, 5)).toBeNull();
  });

  it("a dragged drop skips downbeats within 2 beats of another drop", () => {
    // Drop 1 (410) dragged near the possible drop at 600: 600 is taken, so the next bar line wins
    expect(dropDragTarget(data, d(410), 600.2)?.t).toBe(602);
    expect(dropDragTarget(data, d(410), 599.4)?.t).toBe(598);
    expect(dropDragTarget(data, d(410), 430.3)?.t).toBe(430);
    expect(dropDragTarget(data, d(410), 410.4)?.t).toBe(410); // its own place is fine
  });

  it("a song boundary stays strictly between its neighbours' edges", () => {
    // boundary 1 (1000 s) between song 1 (10..1000) and song 2 (1000..1990)
    expect(boundaryDragTarget(data, 1, 1203.1)?.t).toBe(1204);
    expect(boundaryDragTarget(data, 1, 2)?.t).toBe(12); // never onto the music start
    expect(boundaryDragTarget(data, 1, 1999)?.t).toBe(1988); // never onto the music end
  });

  it("steps a number of bars along the grid", () => {
    expect(stepDownbeat(data.grid, 410, 1)?.t).toBe(412);
    expect(stepDownbeat(data.grid, 410, -8)?.t).toBe(394);
    expect(stepDownbeat(data.grid, bar(1), -1)).toBeNull();
  });

  it("draws downbeat ticks only when they are at least 3 px apart", () => {
    expect(downbeatTicks(data.grid, { start: 400, end: 420 }, 1000)).toHaveLength(10);
    expect(downbeatTicks(data.grid, { start: 0, end: 2000 }, 1000)).toEqual([]); // 1 px per bar
    expect(downbeatTicks(data.grid, { start: 0, end: 600 }, 1000)).not.toEqual([]); // 3.3 px per bar
  });

  it("reads out the drag target", () => {
    expect(dragReadout(data.grid, 410, snapDownbeat(data.grid, 412)!)).toEqual({ line1: "Bar 202 · 6:52.0", line2: "1 bar later" });
    expect(dragReadout(data.grid, 410, snapDownbeat(data.grid, 394)!)).toEqual({ line1: "Bar 193 · 6:34.0", line2: "8 bars earlier" });
    expect(dragReadout(data.grid, 410, snapDownbeat(data.grid, 410)!).line2).toBe("");
  });
});

describe("edits: one gesture, one PATCH, one undo step", () => {
  it("move a drop", () => {
    const e = edits.moveDrop(data, d(810), snapDownbeat(data.grid, 812)!);
    expect(e.ops).toEqual([{ op: "move_drop", t: 810, to: 812 }]);
    expect(e.label).toBe("Move Drop 2");
    expect(e.done).toBe("Drop 2 moved to bar 402, 13:32.0.");
    expect(e.select).toEqual({ kind: "drop", t: 812 });
    expect(e.optimistic).toEqual({ kind: "move", from: 810, to: 812 });
  });

  it("add, remove, promote and confirm drops", () => {
    const add = edits.addDrop(data, 1300.7)!;
    expect(add.ops).toEqual([{ op: "add_drop", t: 1300 }]);
    expect([add.label, add.done, add.select]).toEqual(["Add drop", "Drop added at bar 646.", { kind: "drop", t: 1300 }]);
    const rm = edits.removeDrop(data, d(810));
    expect([rm.ops, rm.label, rm.done]).toEqual([[{ op: "remove_drop", t: 810 }], "Remove Drop 2", "Drop 2 removed."]);
    const pr = edits.promote(data, d(600));
    expect([pr.ops, pr.label, pr.select, pr.optimistic]).toEqual([[{ op: "promote_drop", t: 600 }], "Make it a drop", { kind: "drop", t: 600 }, { kind: "promote", t: 600 }]);
    expect(edits.confirmDrop(data, d(810)).ops).toEqual([{ op: "confirm_drop", t: 810 }]);
  });

  it("Drops: a drop added with its time confirmed (one PATCH); no confirm where the engine would restore or promote off the bar", () => {
    const add = edits.addConfirmed(data, 1300.7)!;
    expect(add.ops).toEqual([{ op: "add_drop", t: 1300 }, { op: "confirm_drop", t: 1300 }]);
    expect([add.label, add.done, add.select]).toEqual(["Add drop", "Drop added at bar 646, confirmed.", { kind: "drop", t: 1300 }]);
    const offBar = analysisData({ drops: [...data.drops, { ...d(600), t: 1300.6, anchor_t: 1300.6, off_downbeat: true }] });
    expect(edits.addConfirmed(offBar, 1300.7)!.ops).toEqual([{ op: "add_drop", t: 1300 }]);
    const removed = analysisData({ overrides: { drops_removed: [{ t: 1300.4, orphaned: false }] } });
    expect(edits.addConfirmed(removed, 1300.7)!.ops).toEqual([{ op: "add_drop", t: 1300 }]);
  });

  it("Drops: not a drop (dismiss), and make it a drop with its time confirmed (one undo step)", () => {
    const dis = edits.dismiss(data, d(600));
    expect([dis.ops, dis.label, dis.done, dis.select, dis.optimistic]).toEqual([
      [{ op: "dismiss_possible", t: 600 }], "Not a drop", "Marked not a drop at bar 296.", undefined, { kind: "dismiss", t: 600 },
    ]);
    const yes = edits.promoteConfirmed(data, d(600));
    expect([yes.ops, yes.label, yes.done, yes.optimistic]).toEqual([
      [{ op: "promote_drop", t: 600 }, { op: "confirm_drop", t: 600 }], "Make it a drop", "Made a drop at bar 296.", { kind: "promote", t: 600, confirmed: true },
    ]);
    // an off-bar drop: Yes snaps it to the nearest bar line and confirms it there (one PATCH, one undo step)
    const withOff = (t: number) => {
      const off = { ...d(810), t, off_downbeat: true };
      return [{ ...data, drops: data.drops.map((x) => (x.t === 810 ? off : x)) }, off] as const;
    };
    const sc = edits.snapConfirm(...withOff(810.6))!;
    expect([sc.ops, sc.label, sc.optimistic]).toEqual([
      [{ op: "move_drop", t: 810.6, to: 810 }, { op: "confirm_drop", t: 810 }], "Confirm Drop 2", { kind: "move", from: 810.6, to: 810, confirmed: true },
    ]);
    // the nearest bar line is taken by another drop: not possible
    expect(edits.snapConfirm(...withOff(410.6))).toBeNull(); // Drop 1 sits on 410
    // off the bar line: the engine refuses a confirm there, so it is only made a drop
    expect(edits.promoteConfirmed(data, { ...d(600), off_downbeat: true }).ops).toEqual([{ op: "promote_drop", t: 600 }]);
  });

  it("split, merge and move a song start", () => {
    const sp = edits.splitSong(data, 1500.6)!;
    expect([sp.ops, sp.label, sp.done, sp.select]).toEqual([[{ op: "split_song", t: 1500 }], "Split song", "Song split at bar 746.", { kind: "boundary", t: 1500 }]);
    expect(edits.merge(1000).ops).toEqual([{ op: "merge_songs", t: 1000 }]);
    const mv = edits.moveBoundary(data, 1, snapDownbeat(data.grid, 1004)!);
    expect(mv.ops).toEqual([{ op: "merge_songs", t: 1000 }, { op: "split_song", t: 1004 }]);
    expect([mv.label, mv.select, mv.optimistic]).toEqual(["Move song start", { kind: "boundary", t: 1004 }, { kind: "boundary", from: 1000, to: 1004 }]);
  });

  it("rename, move beat 1, confirm bar lines, reset", () => {
    const r = edits.renameSong(data, 1, "  Closer ");
    expect([r.ops, r.label]).toEqual([[{ op: "rename_song", t: 1495, name: "Closer" }], "Rename Song 2"]);
    expect(edits.renameSong(data, 1, "").ops).toEqual([{ op: "rename_song", t: 1495, name: null }]);
    expect(edits.renamePart(data.parts[1], "Riser").ops).toEqual([{ op: "rename_part", t: 355, name: "Riser" }]);
    const b = edits.shiftBars(300, 410, 1);
    expect([b.ops, b.label, b.done]).toEqual([[{ op: "shift_bars", start: 300, end: 410, shift: 1 }], "Move beat 1", "Beat 1 moved one beat later."]);
    expect(edits.shiftBars(300, 410, -1).done).toBe("Beat 1 moved one beat earlier.");
    expect(edits.confirmBars(1700, 1736).ops).toEqual([{ op: "confirm_bars", start: 1700, end: 1736 }]);
    expect(edits.reset().ops).toEqual([{ op: "restore", overrides: {} }]);
  });
});

describe("optimistic drawing", () => {
  it("draws a moved drop at its target and a promoted drop solid; nothing else changes", () => {
    const out = applyOptimistic(data, [{ kind: "move", from: 810, to: 812 }, { kind: "promote", t: 600 }]);
    expect(out.drops.map((x) => [x.t, x.visible])).toEqual([[410, true], [600, true], [812, true], [1710, true]]);
    expect(out.parts).toBe(data.parts);
    expect(data.drops[2].t).toBe(810); // input untouched
  });

  it("a possible drop said yes to is checked at once: the count never drops while it saves", () => {
    const out = applyOptimistic(data, [{ kind: "promote", t: 600, confirmed: true }]);
    expect(out.drops.find((x) => x.t === 600)).toMatchObject({ visible: true, confirmed: true });
  });

  it("marks a dismissed possible drop at once", () => {
    const out = applyOptimistic(data, [{ kind: "dismiss", t: 600 }]);
    expect(out.drops.map((x) => [x.t, x.visible, x.dismissed])).toEqual([[410, true, false], [600, false, true], [810, true, false], [1710, true, false]]);
  });

  it("draws a moved song boundary at its target", () => {
    const out = applyOptimistic(data, [{ kind: "boundary", from: 1000, to: 1004 }]);
    expect(out.songs.map((s) => [s.start, s.end])).toEqual([[10, 1004], [1004, 1990]]);
  });
});

describe("wording", () => {
  it("a section becomes a Drop, an Outro; six likely drops are added", () => {
    const p = data.parts[0];
    expect(edits.setPartKind(p, "drop").done).toMatch(/ is now a Drop\.$/);
    expect(edits.setPartKind(p, "outro").done).toMatch(/ is now an Outro\.$/);
    expect(edits.setPartKind(p, "intro").label).toMatch(/^Make .+ an Intro$/);
    expect(edits.promoteMany(data, data.drops).label).toBe(`Add ${data.drops.length} drops`);
  });
});

describe("rejections, snapshots, undo", () => {
  it("maps known engine details to the copy table", () => {
    const mv = edits.moveDrop(data, d(410), snapDownbeat(data.grid, 600)!);
    expect(rejectionText("there is already a drop at 10:00.0", mv, data.grid)).toBe("Not saved: there's already a drop at bar 296.");
    expect(rejectionText("no downbeat near 33:15.0", edits.addDrop(data, 1995) ?? mv, data.grid)).toMatch(/^Not saved: there's no bar line near \d+:\d\d\.\d\.$/);
    expect(rejectionText("the music must last at least 10 s (start 2:04.8, end 2:04.9)", mv, data.grid)).toBe("Not saved: the music must last at least 10 seconds.");
    expect(rejectionText("name longer than 80 characters", mv, data.grid)).toBe("Couldn't make that change: name longer than 80 characters");
  });

  it("a snapshot drops the orphaned flags", () => {
    expect(snapshot({ drops_added: [{ t: 3, orphaned: true }], names: [] })).toEqual({ drops_added: [{ t: 3 }], names: [] });
  });

  it("keeps at most 50 steps and clears redo on a new step", () => {
    let s: UndoStack = { undo: [], redo: [{ label: "x", at: 0, before: {}, after: {} }] };
    for (let i = 0; i < UNDO_MAX + 5; i++) s = pushStep(s, { label: `s${i}`, at: i, before: {}, after: {} });
    expect(s.undo).toHaveLength(UNDO_MAX);
    expect(s.undo[0].label).toBe("s5");
    expect(s.redo).toEqual([]);
  });
});
