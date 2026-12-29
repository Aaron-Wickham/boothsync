/** Long camera names show whole: the row is as tall as the name needs, and what sizes it can be hit. */
import { fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { LaneGrip } from "./LaneGrip";
import { nameLines } from "./TrackHead";

const css = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
const LONG = "Camera 1 overhead wide angle on the mixer and both decks from the left side of the booth, second body, long lens kit";

describe("a camera's name in its row", () => {
  it("counts the lines it needs; a word wider than the column breaks", () => {
    expect(nameLines("Cam 1", 160)).toBe(1);
    expect(nameLines(LONG, 220)).toBeGreaterThan(2);
    expect(nameLines(LONG, 400)).toBeLessThan(nameLines(LONG, 220));
    expect(nameLines("x".repeat(120), 220)).toBeGreaterThan(3);
  });
  it("the grip stops at the height its name needs", () => {
    const change = vi.fn();
    render(<LaneGrip name="Cam 1" px={70} min={67} cssVar="--cam-h-0" onChange={change} />);
    const grip = screen.getByRole("separator", { name: "Cam 1 row height" });
    expect(grip).toHaveAttribute("aria-valuemin", "67");
    fireEvent.keyDown(grip, { key: "ArrowUp" });
    expect(change).toHaveBeenLastCalledWith(67);
  });
});

describe("what CSS alone does", () => {
  const app = css("../styles/app.css");
  it("a row grip can be hit in 24 x 24px, though its strip is thin", () => {
    expect(/\.lane-grip::after\s*\{([^}]*)\}/.exec(app)?.[1]).toMatch(/width: var\(--hit-min\);[^}]*height: var\(--hit-min\)/);
  });
  it("Export: a song map that won't load is read over the start and end handles", () => {
    expect(app).toMatch(/\.timeline:has\(\.song-map \.lane-note\) \.export-handles[^{]*\{[^}]*z-index/);
  });
  it("Export: what the last export wrote takes less of a short window", () => {
    expect(css("../styles/panels.css")).toMatch(/\.export-foot-info \{ max-height: clamp\([^;]*100dvh/);
  });
});
