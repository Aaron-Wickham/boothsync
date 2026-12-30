import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContextMenu, MenuButton, placeMenu, type MenuItem } from "./Menu";

const items = (onSelect = vi.fn()): MenuItem[] => [
  { label: "Copy", onSelect },
  { label: "Paste", disabled: true, hint: "Nothing to paste." },
  { label: "Delete", onSelect, danger: true },
  { label: "Duplicate", onSelect },
];

async function openMenu(list = items()) {
  render(<MenuButton label="Item actions" items={list} />);
  const trigger = screen.getByRole("button", { name: "Item actions" });
  await userEvent.click(trigger);
  return { trigger, menu: screen.getByRole("menu", { name: "Item actions" }) };
}

describe("Menu", () => {
  const spies: Array<(e: KeyboardEvent) => void> = [];
  afterEach(() => spies.splice(0).forEach((s) => window.removeEventListener("keydown", s)));

  it("trigger carries aria-haspopup and aria-expanded; the first enabled item gets focus", async () => {
    const { trigger } = await openMenu();
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("menuitem", { name: "Copy" })).toHaveFocus();
  });

  it("arrow keys inside an open menu do not reach a window keydown listener", async () => {
    await openMenu();
    const spy = vi.fn();
    spies.push(spy);
    window.addEventListener("keydown", spy);
    await userEvent.keyboard("{ArrowDown}");
    expect(spy).not.toHaveBeenCalled();
    // Paste is disabled: skipped
    expect(screen.getByRole("menuitem", { name: "Delete" })).toHaveFocus();
    await userEvent.keyboard("{End}");
    expect(screen.getByRole("menuitem", { name: "Duplicate" })).toHaveFocus();
    await userEvent.keyboard("{Home}");
    expect(screen.getByRole("menuitem", { name: "Copy" })).toHaveFocus();
    await userEvent.keyboard("{ArrowUp}");
    expect(screen.getByRole("menuitem", { name: "Duplicate" })).toHaveFocus();
    expect(spy).not.toHaveBeenCalled();
  });

  it("names start on one line when only some items have an icon, and a note stands under its name", async () => {
    const { menu } = await openMenu([{ label: "Copy grade", disabled: true, hint: "Nothing is changed here yet" }, { label: "Something else" }]);
    expect(screen.getByRole("menuitem", { name: "Something else" }).querySelector(".menu-slot")).not.toBeNull();
    expect(menu.querySelector(".menu-note")).toHaveClass("under-name");
  });

  it("type-ahead jumps to the first item starting with the letter", async () => {
    await openMenu();
    const spy = vi.fn();
    spies.push(spy);
    window.addEventListener("keydown", spy);
    await userEvent.keyboard("d");
    expect(screen.getByRole("menuitem", { name: "Delete" })).toHaveFocus();
    await userEvent.keyboard("d");
    expect(screen.getByRole("menuitem", { name: "Duplicate" })).toHaveFocus();
    expect(spy).not.toHaveBeenCalled();
  });

  it("Enter activates an item and closes the menu", async () => {
    const onSelect = vi.fn();
    const { trigger } = await openMenu(items(onSelect));
    await userEvent.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("focus returns to the trigger", async () => {
    const { trigger } = await openMenu();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
  });

  it("an outside click closes it", async () => {
    await openMenu();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("a hint renders under the item as muted text", async () => {
    await openMenu();
    const paste = screen.getByRole("menuitem", { name: "Paste" });
    expect(paste).toBeDisabled();
    expect(paste).toHaveAccessibleDescription("Nothing to paste.");
    expect(screen.getByText("Nothing to paste.")).toHaveClass("menu-note");
  });

  it("a submenu item swaps the list and Back returns", async () => {
    const pick = vi.fn();
    await openMenu([
      { label: "Lock cut", onSelect: vi.fn() },
      { label: "Camera ▸", submenu: [{ label: "Cam 1", onSelect: pick, checked: true }, { label: "Cam 2", onSelect: pick, checked: false }] },
    ]);
    await userEvent.click(screen.getByRole("menuitem", { name: "Camera ▸" }));
    expect(screen.queryByRole("menuitem", { name: "Lock cut" })).toBeNull();
    const back = screen.getAllByRole("menuitem")[0];
    expect(back).toHaveAccessibleName("Back");
    expect(back).toHaveFocus();
    // one of a set, and a screen reader says which is on
    expect(screen.getByRole("menuitemradio", { name: "Cam 1" })).toBeChecked();
    expect(screen.getByRole("menuitemradio", { name: "Cam 2" })).not.toBeChecked();
    await userEvent.click(back);
    expect(screen.getByRole("menuitem", { name: "Lock cut" })).toBeInTheDocument();
    // focus goes back to the item that opened the submenu
    expect(screen.getByRole("menuitem", { name: "Camera ▸" })).toHaveFocus();
    expect(screen.queryByRole("menuitemradio", { name: "Cam 1" })).toBeNull();
    await userEvent.click(screen.getByRole("menuitem", { name: "Camera ▸" }));
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Cam 2" }));
    expect(pick).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

describe("ContextMenu", () => {
  it("is positioned at the pointer and kept inside the viewport; Esc closes", async () => {
    function Demo() {
      const [open, setOpen] = useState(true);
      return open ? <ContextMenu x={20} y={30} label="Song map item" items={items()} onClose={() => setOpen(false)} /> : null;
    }
    render(<Demo />);
    const menu = screen.getByRole("menu", { name: "Song map item" });
    expect(menu).toHaveClass("menu", "context-menu");
    expect(menu.style.left).toBe("20px");
    expect(menu.style.top).toBe("30px");
    expect(screen.getByRole("menuitem", { name: "Copy" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

describe("placeMenu", () => {
  const view = { width: 1440, height: 900 };
  const rect = (left: number, top: number, w = 24, h = 24) => ({ left, top, right: left + w, bottom: top + h, width: w, height: h, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
  const menu = { width: 220, height: 160 };
  it("opens under its trigger, lined up on its end", () => {
    expect(placeMenu(rect(700, 100), menu, view, "end")).toEqual({ left: 504, top: 128 });
    expect(placeMenu(rect(700, 100), menu, view, "start")).toEqual({ left: 700, top: 128 });
  });
  it("a trigger near the left edge opens rightward, inside the window", () => {
    // the lane-header ⋯ sits about 260 px from the left: lined up on its end the menu would start off screen
    expect(placeMenu(rect(60, 300), menu, view, "end").left).toBe(8);
  });
  it("a trigger near the right edge stays inside the window", () => {
    expect(placeMenu(rect(1420, 300), menu, view, "start").left).toBe(1440 - 8 - 220);
  });
  it("near the bottom it opens upward", () => {
    expect(placeMenu(rect(700, 820), menu, view, "end").top).toBe(820 - 4 - 160);
  });
});

describe("MenuButton with one item", () => {
  it("is a plain button that runs it: never a menu of one", async () => {
    const run = vi.fn();
    render(<MenuButton label="Clips actions" trigger="more" items={[{ label: "Add a clip for every drop", onSelect: run }]} />);
    expect(screen.queryByRole("button", { name: "Clips actions" })).toBeNull();
    const only = screen.getByRole("button", { name: "Add a clip for every drop" });
    expect(only).not.toHaveAttribute("aria-haspopup");
    fireEvent.click(only);
    expect(run).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("off: the reason is shown beside it and describes it", () => {
    render(<MenuButton label="Sync actions" trigger="more" items={[{ label: "Sync all again…", disabled: true, hint: "A sync is running." }]} />);
    const only = screen.getByRole("button", { name: "Sync all again…" });
    expect(only).toBeDisabled();
    expect(screen.getByText("A sync is running.")).toBeVisible();
    expect(only).toHaveAccessibleDescription("A sync is running.");
  });

  it("in a tight row it can be an icon button with its own name", () => {
    render(<MenuButton label="Actions for GX010044" trigger="more" items={[{ label: "Remove recording…", danger: true, onSelect: () => {} }]} singleIcon="delete" singleLabel="Remove GX010044…" />);
    const only = screen.getByRole("button", { name: "Remove GX010044…" });
    expect(only).toHaveClass("icon-btn");
    expect(only).toHaveAttribute("title", "Remove recording…");
  });

  it("two items: a menu as before", () => {
    render(<MenuButton label="More" items={[{ label: "One", onSelect: () => {} }, { label: "Two", onSelect: () => {} }]} />);
    expect(screen.getByRole("button", { name: "More" })).toHaveAttribute("aria-haspopup", "menu");
  });
});
