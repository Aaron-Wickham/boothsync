// @vitest-environment node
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

describe("the export settings join the one history", () => {
  it("undo order on a tie: edit, clips, export, map", () => {
    expect(undoSide({ ...none, exportUndo: 20, mapUndo: 20 })).toBe("export");
    expect(undoSide({ ...none, exportUndo: 20, clipsUndo: 20 })).toBe("clips");
    expect(undoSide({ ...none, exportUndo: 20, editUndo: 20, clipsUndo: 20, mapUndo: 20 })).toBe("edit");
    expect(undoSide({ ...none, exportUndo: 30, editUndo: 20 })).toBe("export");
    expect(undoSide({ ...none, exportUndo: 5 })).toBe("export");
  });
  it("redo order on a tie: map, export, clips, edit; a redo older than a later change is dead", () => {
    expect(redoSide({ ...none, exportRedo: 20, mapRedo: 20 })).toBe("map");
    expect(redoSide({ ...none, exportRedo: 20, clipsRedo: 20 })).toBe("export");
    expect(redoSide({ ...none, exportRedo: 20, editRedo: 20 })).toBe("export");
    expect(redoSide({ ...none, exportRedo: 10, editRedo: 20 })).toBe("export");
    expect(redoSide({ ...none, exportRedo: 10, editUndo: 40 })).toBeNull();
    expect(redoSide({ ...none, editRedo: 10, exportUndo: 40 })).toBeNull();
  });
  it("a fresh export change ends every other redo line, and a fresh change elsewhere ends its", () => {
    let f = freshChange({ ...none, mapRedo: 10, editRedo: 11, clipsRedo: 12, exportUndo: 20 }, 15);
    expect([f.clearMapRedo, f.clearEditRedo, f.clearClipsRedo, f.clearExportRedo]).toEqual([true, true, true, false]);
    f = freshChange({ ...none, exportRedo: 10, clipsUndo: 30 }, 15);
    expect([f.clearMapRedo, f.clearEditRedo, f.clearClipsRedo, f.clearExportRedo]).toEqual([true, true, false, true]);
    f = freshChange({ ...none, exportRedo: 10, mapUndo: 30 }, 15);
    expect(f.clearExportRedo).toBe(true);
    f = freshChange({ ...none, exportRedo: 10, editUndo: 30 }, 15);
    expect(f.clearExportRedo).toBe(true);
  });
  it("an old tops object without export fields still works", () => {
    expect(undoSide({ ...none, editUndo: 3 })).toBe("edit");
    expect(freshChange(none, 0).clearExportRedo).toBe(false);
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

describe("the open clip's edit and the framing", () => {
  const none: HistoryTops = { mapUndo: null, mapRedo: null, editUndo: null, editRedo: null };
  it("join the one history: newest undo, oldest redo", () => {
    expect(undoSide({ ...none, editUndo: 10, clipEditUndo: 20, framingUndo: 15 })).toBe("clipEdit");
    expect(undoSide({ ...none, clipEditUndo: 10, framingUndo: 15 })).toBe("framing");
    expect(redoSide({ ...none, clipEditRedo: 30, framingRedo: 25, editUndo: 10 })).toBe("framing");
  });
  it("a fresh step in either ends the other hooks' redo lines", () => {
    let f = freshChange({ ...none, mapRedo: 10, editRedo: 11, framingRedo: 12, clipEditUndo: 20 }, 15);
    expect([f.clearMapRedo, f.clearEditRedo, f.clearFramingRedo, f.clearClipEditRedo]).toEqual([true, true, true, false]);
    f = freshChange({ ...none, clipEditRedo: 10, framingUndo: 30 }, 15);
    expect([f.clearClipEditRedo, f.clearFramingRedo]).toEqual([true, false]);
  });
});

describe("the settings saved outside the edit join the one history", () => {
  it("the newest step wins, and a fresh one ends the others' redo line", () => {
    expect(undoSide({ ...none, settingsUndo: 30, editUndo: 20 })).toBe("settings");
    expect(redoSide({ ...none, settingsRedo: 10, editRedo: 20 })).toBe("settings");
    expect(redoSide({ ...none, settingsUndo: 40, editRedo: 20 })).toBeNull();
    const f = freshChange({ ...none, settingsUndo: 40, editRedo: 20 }, 20);
    expect(f.clearEditRedo && f.clearMapRedo && f.clearExportRedo).toBe(true);
    expect(f.clearSettingsRedo).toBe(false);
    expect(freshChange({ ...none, editUndo: 50, settingsRedo: 40 }, 40).clearSettingsRedo).toBe(true);
  });
});
