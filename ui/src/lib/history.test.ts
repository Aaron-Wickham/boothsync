import { describe, expect, it } from "vitest";
import { freshChange, redoSide, undoSide, type HistoryTops } from "./history";

const none: HistoryTops = { mapUndo: null, mapRedo: null, editUndo: null, editRedo: null };

describe("one undo history over the song map and the edit", () => {
  it("undoes whichever of the two most recent changes is newer", () => {
    expect(undoSide({ ...none, mapUndo: 10, editUndo: 20 })).toBe("edit");
    expect(undoSide({ ...none, mapUndo: 30, editUndo: 20 })).toBe("map");
    expect(undoSide({ ...none, mapUndo: 30 })).toBe("map");
    expect(undoSide({ ...none, editUndo: 5 })).toBe("edit");
    expect(undoSide(none)).toBeNull();
  });
  it("redoes the change that was undone last: the older of the two redo steps", () => {
    // map edit at 10, edit change at 20, both undone (newest first): redo brings back the map edit first
    expect(redoSide({ ...none, mapRedo: 10, editRedo: 20 })).toBe("map");
    expect(redoSide({ ...none, mapRedo: 30, editRedo: 20 })).toBe("edit");
    expect(redoSide({ ...none, editRedo: 20 })).toBe("edit");
    expect(redoSide(none)).toBeNull();
  });
  it("a redo step older than a change made since is gone (a new change ends the redo line)", () => {
    // the edit step at 20 was undone, then a song map edit was made at 40
    expect(redoSide({ mapUndo: 40, mapRedo: null, editUndo: null, editRedo: 20 })).toBeNull();
    // the redo step is newer than every remaining undo step: still valid
    expect(redoSide({ mapUndo: 10, mapRedo: null, editUndo: null, editRedo: 20 })).toBe("edit");
  });
});

describe("a fresh change ends the other hook's redo line", () => {
  it("map edit M1, undo, edit change E1, undo: redo must not bring M1 back", () => {
    let seen = 0;
    let t: HistoryTops = { ...none, mapUndo: 10 };
    let f = freshChange(t, seen);
    seen = f.seenMax;
    t = { ...none, mapRedo: 10 }; // M1 undone
    f = freshChange(t, seen);
    expect(f.clearEditRedo || f.clearMapRedo).toBe(false);
    seen = f.seenMax;
    t = { ...none, mapRedo: 10, editUndo: 20 }; // E1 made
    f = freshChange(t, seen);
    expect(f.clearMapRedo).toBe(true); // the screen clears the song map's redo stack
    seen = f.seenMax;
    t = { ...none, mapRedo: null, editRedo: 20 }; // cleared, then E1 undone
    f = freshChange(t, seen);
    expect(f.clearMapRedo || f.clearEditRedo).toBe(false);
    expect(redoSide(t)).toBe("edit");
  });
  it("an ordinary undo, undo, redo line is not fresh", () => {
    const f = freshChange({ mapUndo: 10, mapRedo: null, editUndo: null, editRedo: 20 }, 20);
    expect(f.clearMapRedo || f.clearEditRedo).toBe(false);
  });
});

describe("the clip bank joins the one history", () => {
  it("undoes and redoes clip steps in time order among map and edit steps", () => {
    expect(undoSide({ ...none, mapUndo: 10, editUndo: 20, clipsUndo: 30 })).toBe("clips");
    expect(undoSide({ ...none, mapUndo: 10, editUndo: 40, clipsUndo: 30 })).toBe("edit");
    expect(undoSide({ ...none, clipsUndo: 5 })).toBe("clips");
    expect(redoSide({ ...none, clipsRedo: 30, editRedo: 20 })).toBe("edit");
    expect(redoSide({ ...none, clipsRedo: 20, editRedo: 30 })).toBe("clips");
    expect(redoSide({ ...none, mapUndo: 40, clipsRedo: 30 })).toBeNull();
  });
  it("a fresh clip change ends the map's and the edit's redo lines, and the reverse", () => {
    let f = freshChange({ ...none, mapRedo: 10, editRedo: 12, clipsUndo: 20 }, 15);
    expect([f.clearMapRedo, f.clearEditRedo, f.clearClipsRedo]).toEqual([true, true, false]);
    f = freshChange({ ...none, clipsRedo: 10, editUndo: 30 }, 15);
    expect([f.clearMapRedo, f.clearEditRedo, f.clearClipsRedo]).toEqual([true, false, true]);
  });
});
