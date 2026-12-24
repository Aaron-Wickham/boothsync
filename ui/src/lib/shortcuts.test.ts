import { describe, expect, it } from "vitest";
import { shortcutGroups, TIMELINE_SHORTCUTS } from "./shortcuts";

const titles = (path: string) => shortcutGroups(path).map((g) => g.title);
const keys = (path: string, title: string) => shortcutGroups(path).find((g) => g.title === title)!.items.map((s) => s.keys);

describe("the shortcut sheet's groups", () => {
  it("the Clips page lists its own keys only: it has no timeline", () => {
    expect(titles("/p/p1/clips")).toEqual(["Clips", "Everywhere"]);
    expect(keys("/p/p1/clips", "Clips")).toEqual(["C", "← → ↑ ↓", "↵", "R", "⌫ Delete", "⇧C", "Esc"]);
  });
  it("an open clip lists its own keys, its cuts' and the timeline's", () => {
    expect(titles("/p/p1/clips/c1").slice(0, 2)).toEqual(["This clip", "Timeline"]);
    expect(keys("/p/p1/clips/c1", "This clip")).toEqual(expect.arrayContaining(["[ ]", "F", "1–6", "⇧L"]));
  });
  it("lists keys only, never a thing to click", () => {
    expect(keys("/p/p1/import", "This screen")).toEqual(["⇧A", "⇧M", "⌘↵"]);
    expect(TIMELINE_SHORTCUTS.every((s) => s.keys !== "Pencil")).toBe(true);
  });
});
