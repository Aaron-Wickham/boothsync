import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { describe, expect, it } from "vitest";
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

  it("closes on navigation", async () => {
    renderDemo();
    await userEvent.click(screen.getByRole("button", { name: "Jobs" }));
    expect(screen.getByRole("dialog", { name: "Jobs" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closes on Esc and focus returns to the anchor", async () => {
    renderDemo();
    const jobs = screen.getByRole("button", { name: "Jobs" });
    await userEvent.click(jobs);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(jobs).toHaveFocus();
  });
});
