import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { Issue } from "../api/types";
import { IssueList, WaitingSync } from "./IssueList";

const issue = (t: number, text: string): Issue => ({ kind: "held_frame", t, end: t + 2, text, camera_id: null });

describe("things to look at", () => {
  it("counts them, one row each with its time and line; a row jumps the playhead", () => {
    const onJump = vi.fn();
    render(<IssueList issues={[issue(75.6, "A still frame holds."), issue(3, "Wobbly picture.")]} onJump={onJump} />);
    expect(screen.getByRole("heading", { name: "2 things to look at" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "1:15 A still frame holds." }));
    expect(onJump).toHaveBeenCalledWith(75.6);
  });
  it("says one thing in the singular, and nothing at all when the cut is clean", () => {
    const { rerender, container } = render(<IssueList issues={[issue(0, "x")]} onJump={() => {}} />);
    expect(screen.getByRole("heading", { name: "1 thing to look at" })).toBeInTheDocument();
    rerender(<IssueList issues={[]} onJump={() => {}} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<IssueList issues={undefined} onJump={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("recordings waiting for sync", () => {
  it("says how many, with a link to Sync", () => {
    render(
      <MemoryRouter>
        <WaitingSync projectId="p1" n={2} />
      </MemoryRouter>,
    );
    expect(screen.getByText(/2 recordings wait for sync\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sync" })).toHaveAttribute("href", "/p/p1/sync");
  });
  it("nothing when none waits", () => {
    const { container } = render(
      <MemoryRouter>
        <WaitingSync projectId="p1" n={0} />
      </MemoryRouter>,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
