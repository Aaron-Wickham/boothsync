import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Badge, Disclosure, EmptyState, InfoTip, KeyHint, Ladder, Notice, Panel, Progress, Skeleton, StepTrail, Tabs } from "./index";

afterEach(() => localStorage.clear());

describe("feedback", () => {
  it("Notice action calls back; error keeps .notice.error", async () => {
    const fn = vi.fn();
    render(
      <Notice tone="error" action={{ label: "Retry", onClick: fn }}>
        Broke
      </Notice>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(fn).toHaveBeenCalled();
    expect(screen.getByText("Broke").closest(".notice")).toHaveClass("error");
  });
  it("Badge, KeyHint, Skeleton, EmptyState render", () => {
    render(
      <>
        <Badge tone="ok">Done</Badge>
        <KeyHint keys="Space" />
        <Skeleton width={40} />
        <EmptyState title="Nothing" action={<button type="button">Add</button>}>
          Empty here
        </EmptyState>
      </>,
    );
    expect(screen.getByText("Done")).toHaveClass("badge", "ok");
    expect(screen.getByText("Space").tagName).toBe("KBD");
    expect(screen.getByText("Empty here")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add" })).toBeInTheDocument();
  });
  it("Progress reports aria-valuenow, none when indeterminate", () => {
    const { rerender } = render(<Progress label="Sync" value={0.4} message="Working" />);
    expect(screen.getByRole("progressbar", { name: "Sync" })).toHaveAttribute("aria-valuenow", "40");
    rerender(<Progress label="Sync" value={null} />);
    expect(screen.getByRole("progressbar", { name: "Sync" })).not.toHaveAttribute("aria-valuenow");
  });
});

describe("layout", () => {
  it("Panel is a labelled section", () => {
    render(
      <Panel title="Edit" actions={<button type="button">Go</button>}>
        x
      </Panel>,
    );
    expect(screen.getByRole("region", { name: "Edit" })).toHaveClass("panel");
  });
  it("Disclosure toggles", async () => {
    render(
      <Disclosure title="More" summary="3 items">
        <p>Inside</p>
      </Disclosure>,
    );
    const b = screen.getByRole("button", { name: /More/ });
    expect(b).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("Inside", { selector: "p" }).parentElement).toHaveAttribute("hidden");
    await userEvent.click(b);
    expect(b).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Inside")).toBeInTheDocument();
  });
  it("Tabs: ArrowRight moves, persists to storageKey", async () => {
    function T() {
      const [v, setV] = useState("edit");
      return (
        <Tabs label="Edit panel" value={v} onChange={setV} storageKey="setcut:edit-tab:p1" tabs={[{ id: "edit", label: "Edit" }, { id: "clips", label: "Clips", count: 2, ariaLabel: "Clips, 2" }]} />
      );
    }
    render(<T />);
    screen.getByRole("tab", { name: "Edit" }).focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Clips, 2" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "Clips, 2" })).toHaveFocus();
    expect(localStorage.getItem("setcut:edit-tab:p1")).toBe("clips");
  });
});

describe("Tabs details", () => {
  function T3({ k }: { k?: string }) {
    const [v, setV] = useState("a");
    return <Tabs label="T" idPrefix="x" value={v} onChange={setV} storageKey={k} tabs={[{ id: "a", label: "A" }, { id: "b", label: "B", count: 3 }, { id: "c", label: "C" }]} />;
  }
  it("id and aria-controls formats match EditControls", () => {
    render(<T3 />);
    const a = screen.getByRole("tab", { name: "A" });
    expect(a.id).toBe("x-tab-a");
    expect(a).toHaveAttribute("aria-controls", "x-panel-a");
    expect(screen.getByRole("tab", { name: /B/ })).toHaveTextContent("3");
  });
  it("ArrowLeft wraps, ArrowRight wraps, Home/End jump, click persists", async () => {
    render(<T3 k="k1" />);
    screen.getByRole("tab", { name: "A" }).focus();
    await userEvent.keyboard("{ArrowLeft}");
    expect(screen.getByRole("tab", { name: "C" })).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "A" })).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{End}");
    expect(screen.getByRole("tab", { name: "C" })).toHaveFocus();
    await userEvent.keyboard("{Home}");
    expect(screen.getByRole("tab", { name: "A" })).toHaveFocus();
    await userEvent.click(screen.getByRole("tab", { name: /B/ }));
    expect(localStorage.getItem("k1")).toBe("b");
  });
});

describe("navigation and guidance", () => {
  it("Ladder selects; current is aria-current", async () => {
    const fn = vi.fn();
    render(<Ladder levels={[{ id: "a", label: "Auto" }, { id: "b", label: "Shots" }]} current="a" onSelect={fn} />);
    expect(screen.getByRole("navigation", { name: "Editing level" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Auto" })).toHaveAttribute("aria-current", "true");
    await userEvent.click(screen.getByRole("button", { name: "Shots" }));
    expect(fn).toHaveBeenCalledWith("b");
  });
  it("StepTrail names done steps and marks the current page", () => {
    render(
      <MemoryRouter>
        <StepTrail steps={[{ id: "1", label: "Import", state: "done", href: "/a" }, { id: "2", label: "Sync", state: "current", href: "/b" }, { id: "3", label: "Edit", state: "next", href: "/c" }]} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: "Import, done" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sync" })).toHaveAttribute("aria-current", "page");
  });
  it("InfoTip opens on click and Esc closes it", async () => {
    render(
      <MemoryRouter>
        <InfoTip label="Sync">Explains sync</InfoTip>
      </MemoryRouter>,
    );
    await userEvent.click(screen.getByRole("button", { name: "About Sync" }));
    expect(screen.getByText("Explains sync")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByText("Explains sync")).toBeNull();
  });
});
