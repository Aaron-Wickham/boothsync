import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Dialog } from "./Dialog";
import { topLayerOpen } from "./layers";
import { MenuButton } from "./Menu";

function Demo() {
  const [open, setOpen] = useState(true);
  return open ? (
    <Dialog title="Settings" onClose={() => setOpen(false)}>
      <MenuButton label="More" items={[{ label: "Reset", onSelect: () => {} }, { label: "Rename", onSelect: () => {} }]} />
    </Dialog>
  ) : null;
}

describe("layers", () => {
  it("Esc closes the topmost layer only", async () => {
    render(<Demo />);
    expect(topLayerOpen()).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(topLayerOpen()).toBe(false);
  });

  it("an Esc that closes a layer does not reach a window keydown listener", async () => {
    render(<Demo />);
    const spy = vi.fn();
    window.addEventListener("keydown", spy);
    await userEvent.keyboard("{Escape}");
    window.removeEventListener("keydown", spy);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });
});
