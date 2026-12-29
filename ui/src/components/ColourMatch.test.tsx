import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { cam, project, rec } from "../test/fixtures";
import type { ExportView } from "../api/types";
import { quiet } from "../test/quiet";
import { ColourMatchSection, CompareCameras } from "./ColourMatch";

const p = project({ cameras: [cam("GOPRO 1", [rec("r1")], "c1"), cam("GOPRO 2", [rec("r2")], "c2"), cam("Empty", [], "c3")] });

describe("Compare cameras: the 16 measured moments as a strip", () => {
  it("shows 16 small pictures of the first camera, the middle one chosen; a click or an arrow moves every camera there", () => {
    render(<CompareCameras project={p} onClose={vi.fn()} />);
    const strip = screen.getByRole("radiogroup", { name: "Moment" });
    const moments = within(strip).getAllByRole("radio");
    expect(moments).toHaveLength(16);
    expect(moments[8]).toBeChecked();
    expect(moments[0].querySelector("img")).toHaveAttribute("src", expect.stringContaining("camera_id=c1&moment=0&matched=true"));
    // only cameras with footage are compared
    expect(screen.getAllByRole("img", { name: /matched$/ }).map((i) => i.getAttribute("alt"))).toEqual(["GOPRO 1, matched", "GOPRO 2, matched"]);

    fireEvent.click(moments[3]);
    expect(within(strip).getByRole("radio", { name: "Moment 4 of 16" })).toBeChecked();
    expect(screen.getByRole("img", { name: "GOPRO 2, matched" })).toHaveAttribute("src", expect.stringContaining("camera_id=c2&moment=3"));
    fireEvent.keyDown(within(strip).getByRole("radio", { checked: true }), { key: "ArrowRight" });
    expect(within(strip).getByRole("radio", { name: "Moment 5 of 16" })).toBeChecked();
    fireEvent.keyDown(within(strip).getByRole("radio", { checked: true }), { key: "End" });
    expect(within(strip).getByRole("radio", { name: "Moment 16 of 16" })).toBeChecked();
    expect(screen.getByText("Moment 16 of 16")).toBeInTheDocument();
  });

  it("Before shows the frames as filmed; a strip picture that won't load shows its number, for that view only", () => {
    render(<CompareCameras project={p} onClose={vi.fn()} />);
    const strip = screen.getByRole("radiogroup", { name: "Moment" });
    fireEvent.error(within(strip).getAllByRole("radio")[2].querySelector("img")!);
    expect(within(strip).getAllByRole("radio")[2]).toHaveTextContent("3");
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Show" })).getByRole("radio", { name: "Before" }));
    expect(screen.getByRole("img", { name: "GOPRO 1, as filmed" })).toHaveAttribute("src", expect.stringContaining("matched=false"));
    expect(within(strip).getAllByRole("radio")[2].querySelector("img")).toHaveAttribute("src", expect.stringContaining("moment=2&matched=false"));
  });
});

describe("the color suggestion", () => {
  const view = (colour: ExportView["colour"]) => ({ colour }) as ExportView;
  it("cameras that look clearly different while matching is off: one line, and the switch turns it on", async () => {
    const onChange = vi.fn().mockResolvedValue(true);
    render(<ColourMatchSection project={p} view={view({ on: false, reference_id: null, cameras: [], suggest: true })} onChange={onChange} />);
    expect(screen.getByText("Your cameras look different.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("switch", { name: "Match camera color" }));
    expect(onChange).toHaveBeenCalledWith({ on: true });
    await quiet();
  });
  it("fills in when the engine has compared the cameras; nothing is said while it does", () => {
    const at = (suggest: boolean | null) => <ColourMatchSection project={p} view={view({ on: false, reference_id: null, cameras: [], suggest })} onChange={vi.fn()} />;
    const { rerender } = render(at(null));
    expect(screen.queryByText("Your cameras look different.")).toBeNull();
    expect(screen.getByRole("switch", { name: "Match camera color" })).toBeEnabled();
    rerender(at(true));
    expect(screen.getByText("Your cameras look different.")).toBeInTheDocument();
  });
  it("nothing when they match, or when matching is on (never turned on by itself)", () => {
    const onChange = vi.fn();
    const { rerender } = render(<ColourMatchSection project={p} view={view({ on: false, reference_id: null, cameras: [] })} onChange={onChange} />);
    expect(screen.queryByText("Your cameras look different.")).toBeNull();
    rerender(<ColourMatchSection project={p} view={view({ on: true, reference_id: "c1", cameras: [], suggest: true })} onChange={onChange} />);
    expect(screen.queryByText("Your cameras look different.")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });
});
