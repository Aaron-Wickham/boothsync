import { render, screen } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it } from "vitest";
import { Panel } from "./index";

describe("Panel", () => {
  it("has a header to drag by, a title that can take focus, a count, a body and a foot", () => {
    const title = createRef<HTMLHeadingElement>();
    render(<Panel title="Clips" label="Clips panel" icon="clips" count={12} titleRef={title} actions={<button type="button">More</button>} foot={<button type="button">Export</button>}>Body</Panel>);
    const panel = screen.getByRole("region", { name: "Clips panel" });
    expect(panel.querySelector(".panel-head")).toHaveTextContent("Clips12More");
    expect(panel.querySelector(".panel-body")).toHaveTextContent("Body");
    expect(panel.querySelector(".panel-foot")).toHaveTextContent("Export");
    title.current!.focus();
    expect(screen.getByRole("heading", { level: 2, name: "Clips" })).toHaveFocus();
  });
  it("draws no foot when there is nothing in it", () => {
    render(<Panel title="Drops">Body</Panel>);
    expect(screen.getByRole("region", { name: "Drops" }).querySelector(".panel-foot")).toBeNull();
  });
});
