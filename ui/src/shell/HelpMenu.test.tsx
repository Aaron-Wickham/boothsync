import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import HelpMenu from "./HelpMenu";

describe("Help", () => {
  it("with the shortcut sheet as its only item it opens the sheet directly: no menu of one", () => {
    const onShortcuts = vi.fn();
    render(<HelpMenu tour={null} onShortcuts={onShortcuts} />);
    const help = screen.getByRole("button", { name: "Help" });
    expect(help).toHaveAttribute("title", "Keyboard shortcuts (?)");
    expect(help).not.toHaveAttribute("aria-haspopup", "menu");
    fireEvent.click(help);
    expect(onShortcuts).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("on a screen with a tour it is a menu: the tour first, then Keyboard shortcuts", () => {
    const start = vi.fn();
    const onShortcuts = vi.fn();
    render(<HelpMenu tour={{ label: "Show the Import tour", start }} onShortcuts={onShortcuts} />);
    fireEvent.click(screen.getByRole("button", { name: "Help" }));
    const items = screen.getAllByRole("menuitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("Show the Import tour");
    expect(items[1]).toHaveTextContent(/Keyboard shortcuts/);
    fireEvent.click(screen.getByRole("menuitem", { name: /Show the Import tour/ }));
    expect(start).toHaveBeenCalledTimes(1);
  });
});
