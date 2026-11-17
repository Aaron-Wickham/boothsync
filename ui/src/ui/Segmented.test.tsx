import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { Segmented } from "./Segmented";

function Demo() {
  const [v, setV] = useState("a");
  return <Segmented label="Pick" value={v} onChange={setV} options={[{ value: "a", label: "A" }, { value: "b", label: "B" }]} />;
}

describe("Segmented", () => {
  it("ArrowRight moves the checked option and focus", async () => {
    render(<Demo />);
    const a = screen.getByRole("radio", { name: "A" });
    a.focus();
    await userEvent.keyboard("{ArrowRight}");
    const b = screen.getByRole("radio", { name: "B" });
    expect(b).toHaveAttribute("aria-checked", "true");
    expect(a).toHaveAttribute("tabindex", "-1");
    await waitFor(() => expect(b).toHaveFocus());
    expect(screen.getByRole("radiogroup", { name: "Pick" })).toBeInTheDocument();
    expect(b).toHaveClass("btn", "ghost");
  });

  it("passes a tooltip, a key hint and the Space-audition marker to each radio", () => {
    render(<Segmented label="Pick" value="a" onChange={() => {}} dataSpace="audition" options={[{ value: "a", label: "A", title: "A (B)", keyShortcuts: "B" }]} />);
    const a = screen.getByRole("radio", { name: "A" });
    expect(a).toHaveAttribute("title", "A (B)");
    expect(a).toHaveAttribute("aria-keyshortcuts", "B");
    expect(a).toHaveAttribute("data-space", "audition");
  });
});
