// @vitest-environment node
import { describe, expect, it } from "vitest";
import { menuIcon } from "./menuIcon";

describe("menuIcon", () => {
  it("names the icon from the item's words", () => {
    expect(menuIcon("Delete song")).toBe("delete");
    expect(menuIcon("Remove drop 2")).toBe("delete");
    expect(menuIcon("Split here")).toBe("split");
    expect(menuIcon("Merge with previous")).toBe("merge");
    expect(menuIcon("Rename Song 1")).toBe("rename");
    expect(menuIcon("Try another")).toBe("reroll");
    expect(menuIcon("Lock cut")).toBe("lock");
    expect(menuIcon("Unlock cut")).toBe("unlock");
    expect(menuIcon("Camera…")).toBe("camera");
    expect(menuIcon("Re-run analysis…")).toBe("rerun");
    expect(menuIcon("Reset edits…")).toBe("reset");
    expect(menuIcon("Show in Finder")).toBe("folderOpen");
    expect(menuIcon("Play from start")).toBe("play");
  });
  it("leaves names alone", () => {
    expect(menuIcon("GOPRO 1")).toBeNull();
    expect(menuIcon("Song 2")).toBeNull();
    for (const name of ["Open Air", "Copy Cat", "Play Room", "New camera", "Show Floor", "Free Stage", "Split Screen", "Lock Side", "Move D", "Clear View", "Add Cam", "Paste Up", "Camera 2"])
      expect(menuIcon(name), name).toBeNull();
  });
  it("knows every command of the menus", () => {
    for (const c of ["Add as clip", "Add files…", "Add the 2 likely drops", "Copy folder path", "Paste a path…", "Free up disk space", "Remove from BoothSync…", "Show in full set", "Show the Cuts tour", "Show Cameras", "Move beat 1 one beat later", "Make it a drop", "Set mix", "Edit…", "Replace…", "Undo Remove Drop 2", "Unlock all cuts…", "Bar lines are right", "Open", "Reset camera mix"])
      expect(menuIcon(c), c).not.toBeNull();
  });
});
