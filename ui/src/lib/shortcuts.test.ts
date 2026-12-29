import { describe, expect, it } from "vitest";
import { controlKeeps, shortcutGroups, TIMELINE_SHORTCUTS } from "./shortcuts";

const titles = (path: string) => shortcutGroups(path).map((g) => g.title);
const keys = (path: string, title: string) => shortcutGroups(path).find((g) => g.title === title)!.items.map((s) => s.keys);

describe("the shortcut sheet's groups", () => {
  it("the Clips page lists its own keys only: it has no timeline", () => {
    expect(titles("/p/p1/clips")).toEqual(["Clips", "Everywhere"]);
    expect(keys("/p/p1/clips", "Clips")).toEqual(["C", "← → ↑ ↓", "↵", "R", "⌫ Delete", "⇧C", "Esc"]);
  });
  it("an open clip lists its own keys, its cuts' and the timeline's", () => {
    expect(titles("/p/p1/clips/c1").slice(0, 2)).toEqual(["This clip", "Timeline"]);
    expect(keys("/p/p1/clips/c1", "This clip")).toEqual(expect.arrayContaining(["[ ]", "F", "1–9", "⇧L"]));
  });
  it("an open clip lists no key of the song and section rows, which it doesn't show", () => {
    const timeline = shortcutGroups("/p/p1/clips/c1").find((g) => g.title === "Timeline")!;
    expect(timeline.items.some((s) => s.action.startsWith("In Songs or Sections"))).toBe(false);
    expect(shortcutGroups("/p/p1/drops").find((g) => g.title === "Timeline")!.items.some((s) => s.action.startsWith("In Songs or Sections"))).toBe(true);
  });

  it("lists keys only, never a thing to click", () => {
    expect(keys("/p/p1/import", "This screen")).toEqual(["⇧A", "⇧M", "⌘Z ⇧⌘Z", "⌘↵"]);
    expect(TIMELINE_SHORTCUTS.every((s) => s.keys !== "Pencil")).toBe(true);
  });
});

describe("controlKeeps", () => {
  const press = (html: string, key: string, init: KeyboardEventInit = {}) => {
    document.body.innerHTML = html;
    let kept: boolean | null = null;
    const on = (e: KeyboardEvent) => (kept = controlKeeps(e));
    window.addEventListener("keydown", on);
    document.body.firstElementChild!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init }));
    window.removeEventListener("keydown", on);
    return kept;
  };
  it("a dragged slider keeps its arrows only, so ⌘Z undoes it and Space plays", () => {
    const slider = '<input type="range">';
    expect(press(slider, "ArrowRight")).toBe(true);
    expect(press(slider, "z", { metaKey: true })).toBe(false);
    expect(press(slider, " ")).toBe(false);
  });
  it("a text field keeps every key, a tick box Space", () => {
    expect(press('<input type="text">', "z", { metaKey: true })).toBe(true);
    expect(press("<textarea></textarea>", " ")).toBe(true);
    expect(press('<input type="checkbox">', " ")).toBe(true);
    expect(press('<input type="checkbox">', "z", { metaKey: true })).toBe(false);
    expect(press("<button>Go</button>", " ")).toBe(false);
  });
});
