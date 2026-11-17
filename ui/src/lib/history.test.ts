import { describe, expect, it } from "vitest";
import { redoSide, undoSide, type HistoryTops } from "./history";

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
