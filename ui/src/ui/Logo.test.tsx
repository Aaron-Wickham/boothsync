import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import Logo from "./Logo";

describe("Logo", () => {
  it("is an img named BoothSync, 22 high by default", () => {
    render(<Logo />);
    const svg = screen.getByRole("img", { name: "BoothSync" });
    expect(svg).toHaveAttribute("height", "22");
  });

  it("draws the mark and the word in the text token: the brand is black and white", () => {
    const { container } = render(<Logo />);
    const outer = container.querySelector("svg > g") as SVGGElement;
    expect(outer.style.fill).toBe("var(--text)");
    expect(outer.querySelectorAll(":scope > g")).toHaveLength(2); // the mark, then the word
  });

  it("renders only the mark for variant=mark", () => {
    const { container } = render(<Logo variant="mark" height={16} />);
    expect(screen.getByRole("img", { name: "BoothSync" })).toHaveAttribute("height", "16");
    const groups = container.querySelectorAll("g");
    expect(groups).toHaveLength(1);
    expect((groups[0] as SVGGElement).style.fill).toBe("var(--text)");
  });
});
