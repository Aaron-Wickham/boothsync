import { describe, expect, it } from "vitest";
import { clickedControl, controlKeeps, shortcutGroups, TIMELINE_SHORTCUTS } from "./shortcuts";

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

describe("clickedControl", () => {
  const make = (html: string) => {
    document.body.innerHTML = html;
    return document.body.firstElementChild as HTMLElement;
  };
  const click = (el: HTMLElement) => {
    el.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    el.focus();
    el.dispatchEvent(new Event("pointerup", { bubbles: true }));
    return el;
  };
  it("a clicked button, segment or slider gives the arrows back; a text field never does", () => {
    expect(clickedControl(click(make("<button>Club</button>")))).toBe(true);
    expect(clickedControl(click(make('<input type="range">')))).toBe(true);
    expect(clickedControl(click(make('<input type="text">')))).toBe(false);
    expect(clickedControl(click(make("<textarea></textarea>")))).toBe(false);
    expect(clickedControl(document.body)).toBe(false);
  });
  it("a control the keys or the app put the focus on keeps them, until it is clicked", () => {
    const [a, b] = [...make("<div><button>Smooth</button><button>Club</button></div>").querySelectorAll("button")];
    click(a);
    b.focus(); // Tab, or the app moving on
    expect(clickedControl(b)).toBe(false);
    b.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    b.dispatchEvent(new Event("pointerup", { bubbles: true })); // it had the focus already
    expect(clickedControl(b)).toBe(true);
  });
});
