import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { Popover } from "./Popover";

function Demo() {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const navigate = useNavigate();
  return (
    <>
      <button ref={anchor} type="button" onClick={() => setOpen((o) => !o)}>
        Jobs
      </button>
      <button type="button" onClick={() => navigate("/elsewhere")}>
        Go
      </button>
      <Popover anchorRef={anchor} open={open} onClose={() => setOpen(false)} label="Jobs">
        <p>Nothing running.</p>
      </Popover>
    </>
  );
}

const renderDemo = () =>
  render(
    <MemoryRouter>
      <Demo />
    </MemoryRouter>,
  );

describe("Popover", () => {
  it("is a non-modal dialog that closes on an outside mousedown", async () => {
    renderDemo();
    await userEvent.click(screen.getByRole("button", { name: "Jobs" }));
    const pop = screen.getByRole("dialog", { name: "Jobs" });
    expect(pop).toHaveClass("popover");
    expect(pop).not.toHaveAttribute("aria-modal");
    fireEvent.mouseDown(pop);
    expect(screen.getByRole("dialog", { name: "Jobs" })).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("takes the focus as it opens, and gives it back when it closes with the focus inside", async () => {
    function Card() {
      const anchor = useRef<HTMLButtonElement>(null);
      const [open, setOpen] = useState(false);
      return (
        <>
          <button ref={anchor} onClick={() => setOpen(true)}>View</button>
          <Popover anchorRef={anchor} open={open} onClose={() => setOpen(false)} label="View">
            <button onClick={() => setOpen(false)}>Pick</button>
          </Popover>
        </>
      );
    }
    render(<MemoryRouter><Card /></MemoryRouter>);
    await userEvent.click(screen.getByRole("button", { name: "View" }));
    expect(screen.getByRole("dialog", { name: "View" })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole("button", { name: "Pick" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "View" })).toHaveFocus();
  });

  it("stays under its anchor when a change made in it moves the anchor", async () => {
    let top = 100;
    vi.spyOn(HTMLButtonElement.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(500, top, 100, 30));
    function Moves() {
      const anchor = useRef<HTMLButtonElement>(null);
      const [, again] = useState(0);
      return (
        <>
          <button ref={anchor}>View</button>
          <Popover anchorRef={anchor} open onClose={() => {}} label="View">
            <button onClick={() => { top = 300; again(1); }}>Watch</button>
          </Popover>
        </>
      );
    }
    render(<MemoryRouter><Moves /></MemoryRouter>);
    const pop = screen.getByRole("dialog", { name: "View" });
    expect(pop.style.top).toBe("134px");
    fireEvent.click(screen.getByRole("button", { name: "Watch" }));
    expect(pop.style.top).toBe("334px");
    vi.restoreAllMocks();
  });

  it("closes on navigation", async () => {
    renderDemo();
    await userEvent.click(screen.getByRole("button", { name: "Jobs" }));
    expect(screen.getByRole("dialog", { name: "Jobs" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("navigation while closed does not call onClose", () => {
    const onClose = vi.fn();
    function Closed() {
      const anchor = useRef<HTMLButtonElement>(null);
      const navigate = useNavigate();
      return (
        <>
          <button ref={anchor} type="button" onClick={() => navigate("/x")}>
            Go
          </button>
          <Popover anchorRef={anchor} open={false} onClose={onClose} label="Jobs">
            <p>x</p>
          </Popover>
        </>
      );
    }
    render(
      <MemoryRouter>
        <Closed />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes on Esc and focus returns to the anchor", async () => {
    renderDemo();
    const jobs = screen.getByRole("button", { name: "Jobs" });
    await userEvent.click(jobs);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(jobs).toHaveFocus();
  });

  it("repositions on scroll and resize", async () => {
    let bottom = 100;
    const spy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const b = this.tagName === "BUTTON" ? bottom : 0;
      return { top: b - 20, bottom: b, left: 0, right: 200, width: 200, height: 20, x: 0, y: b - 20, toJSON() {} } as DOMRect;
    });
    renderDemo();
    await userEvent.click(screen.getByRole("button", { name: "Jobs" }));
    const pop = screen.getByRole("dialog", { name: "Jobs" });
    expect(pop.style.top).toBe("104px");
    bottom = 150;
    fireEvent.scroll(window);
    expect(pop.style.top).toBe("154px");
    bottom = 200;
    fireEvent(window, new Event("resize"));
    expect(pop.style.top).toBe("204px");
    spy.mockRestore();
  });
});
