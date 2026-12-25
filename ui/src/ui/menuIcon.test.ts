import { describe, expect, it } from "vitest";
import { menuIcon } from "./menuIcon";

describe("menuIcon", () => {
  it("names the icon from the item's words", () => {
    expect(menuIcon("Delete song")).toBe("delete");
    expect(menuIcon("Remove drop 2")).toBe("delete");
    expect(menuIcon("Split song here")).toBe("split");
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
  });
});
