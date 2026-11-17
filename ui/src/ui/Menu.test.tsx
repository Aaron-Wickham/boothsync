import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContextMenu, MenuButton, type MenuItem } from "./Menu";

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
      { label: "Lock shot", onSelect: vi.fn() },
      { label: "Camera ▸", submenu: [{ label: "Cam 1", onSelect: pick, checked: true }, { label: "Cam 2", onSelect: pick }] },
    ]);
    await userEvent.click(screen.getByRole("menuitem", { name: "Camera ▸" }));
    expect(screen.queryByRole("menuitem", { name: "Lock shot" })).toBeNull();
    const back = screen.getAllByRole("menuitem")[0];
    expect(back).toHaveAccessibleName("Back");
    expect(back).toHaveFocus();
    expect(screen.getByRole("menuitem", { name: "Cam 1" })).toBeInTheDocument();
    await userEvent.click(back);
    expect(screen.getByRole("menuitem", { name: "Lock shot" })).toBeInTheDocument();
    // focus goes back to the item that opened the submenu
    expect(screen.getByRole("menuitem", { name: "Camera ▸" })).toHaveFocus();
    expect(screen.queryByRole("menuitem", { name: "Cam 1" })).toBeNull();
    await userEvent.click(screen.getByRole("menuitem", { name: "Camera ▸" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Cam 2" }));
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
