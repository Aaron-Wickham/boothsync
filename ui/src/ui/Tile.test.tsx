import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { ChoiceTiles } from "./ChoiceTiles";
import { Tile, TileGrid } from "./index";

function Looks({ start = null }: { start?: string | null }) {
  const [v, setV] = useState<string | null>(start);
  return (
    <TileGrid
      label="Look"
      min={140}
      value={v}
      onChange={setV}
      options={[
        { value: "a", name: "Balanced", caption: "Cuts on the phrase", badge: "Best", picture: <img alt="" /> },
        { value: "b", name: "Off", disabled: true },
        { value: "c", name: "Fast" },
      ]}
    />
  );
}

describe("TileGrid", () => {
  it("is a radiogroup: named by the name, described by caption and badge, nothing lit until chosen", async () => {
    render(<Looks />);
    const group = screen.getByRole("radiogroup", { name: "Look" });
    expect(group.style.getPropertyValue("--tile-min")).toBe("140px");
    const a = screen.getByRole("radio", { name: "Balanced" });
    expect(a).toHaveAccessibleDescription("Cuts on the phrase Best");
    expect(screen.queryByRole("radio", { checked: true })).toBeNull();
    expect(a).toHaveAttribute("tabindex", "0");
    await userEvent.click(a);
    expect(a).toBeChecked();
  });

  it("arrows move and choose, skipping a tile that is off; one tab stop", async () => {
    render(<Looks start="a" />);
    screen.getByRole("radio", { name: "Balanced" }).focus();
    await userEvent.keyboard("{ArrowRight}");
    const c = screen.getByRole("radio", { name: "Fast" });
    expect(c).toBeChecked();
    expect(c).toHaveFocus();
    expect(screen.getAllByRole("radio").filter((r) => r.tabIndex === 0)).toEqual([c]);
    await userEvent.keyboard("{ArrowRight}");
    expect(c).toBeChecked();
  });
});

describe("a chosen option that is off", () => {
  it("leaves the tab stop to the first that isn't, so the group can still be reached", () => {
    render(<Looks start="b" />);
    render(<ChoiceTiles label="Shape" value="tall" onChange={() => {}} options={[{ value: "wide", label: "Wide" }, { value: "tall", label: "Tall", disabled: true }]} />);
    expect(screen.getAllByRole("radio").filter((r) => r.tabIndex === 0).map((r) => r.textContent)).toEqual([expect.stringContaining("Balanced"), "Wide"]);
  });
});

describe("Tile", () => {
  it("is a button with its own tools beside it, lit when selected", async () => {
    const open = vi.fn();
    const rename = vi.fn();
    render(
      <TileGrid label="Clips">
        <Tile name="Drop one" caption="0:32" shape="tall" selected onClick={open} tools={<button type="button" onClick={rename}>Rename</button>} />
      </TileGrid>,
    );
    expect(screen.getByRole("group", { name: "Clips" })).toBeInTheDocument();
    const t = screen.getByRole("button", { name: "Drop one" });
    expect(t).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(rename).toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    await userEvent.click(t);
    expect(open).toHaveBeenCalled();
  });
});
