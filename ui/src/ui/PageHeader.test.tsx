import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PageHeader, StatusDot } from "./index";

describe("PageHeader", () => {
  it("is a named region: the status, then links, the second way and the one primary", () => {
    render(<PageHeader status="60 cuts" detail="Watch it through." links={<a href="#a">Details</a>} secondary={<button type="button">Later</button>} action={<button type="button">Next</button>} />);
    const r = screen.getByRole("region", { name: "Next step" });
    expect(r).toHaveTextContent(/^60 cuts Watch it through\.DetailsLaterNext$/);
    expect(screen.getByText("Watch it through.")).toHaveClass("sr-only");
  });
});

describe("StatusDot", () => {
  it("is decoration beside words, and named when it stands alone", () => {
    const { container } = render(<><StatusDot kind="ok" /><StatusDot kind="rec" label="Recording" /></>);
    expect(container.firstChild).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByRole("img", { name: "Recording" })).toHaveClass("status-dot", "rec");
  });
});
