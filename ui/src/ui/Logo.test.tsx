import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import Logo from "./Logo";

describe("Logo", () => {
  it("is an img named BoothSync, 22 high by default", () => {
    render(<Logo />);
    const svg = screen.getByRole("img", { name: "BoothSync" });
    expect(svg).toHaveAttribute("height", "22");
  });

  it("colours the mark with the accent token and the wordmark with the text token", () => {
    const { container } = render(<Logo />);
    const groups = container.querySelectorAll("g");
    expect(groups).toHaveLength(2);
    expect((groups[0] as SVGGElement).style.fill).toBe("var(--accent)");
    expect((groups[1] as SVGGElement).style.fill).toBe("var(--text)");
  });

  it("renders only the mark for variant=mark", () => {
    const { container } = render(<Logo variant="mark" height={16} />);
    expect(screen.getByRole("img", { name: "BoothSync" })).toHaveAttribute("height", "16");
    const groups = container.querySelectorAll("g");
    expect(groups).toHaveLength(1);
    expect((groups[0] as SVGGElement).style.fill).toBe("var(--accent)");
  });
});
