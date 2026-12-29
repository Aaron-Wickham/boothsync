import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Tour, useTour } from "./Tour";

const steps = [
  { target: "#a", title: "First", body: "One" },
  { target: "#b", title: "Second", body: "Two" },
];
function Host() {
  const t = useTour("t1");
  return (
    <>
      <button id="a" type="button">
        A
      </button>
      <Tour id="t1" steps={steps} open={t.open} onClose={t.close} focusOnOpen={t.focusOnOpen} />
      <button type="button" onClick={t.start}>
        Replay
      </button>
    </>
  );
}
afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("a tour card at a timeline row", () => {
  it("starts past the names, so it covers none of them", () => {
    const row = { left: 24, right: 744, top: 500, bottom: 540 };
    expect(placeCard(row, 280, 100, 1100, 700, 12, 256)).toEqual({ top: 392, left: 256 });
    expect(placeCard(row, 280, 100, 1100, 700)).toEqual({ top: 392, left: 24 }); // anything else: at its own edge
  });
  it("a row's name and track are one target: the card is above both, right of the name", () => {
    const boxes: Record<string, DOMRect> = { name: new DOMRect(24, 500, 220, 32), track: new DOMRect(244, 500, 500, 32) };
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return boxes[this.id] ?? new DOMRect(0, 0, 280, 100);
    });
    vi.stubGlobal("innerWidth", 1100);
    vi.stubGlobal("innerHeight", 700);
    render(
      <>
        <div id="name" className="r" />
        <div id="track" className="r" />
        <Tour id="t2" steps={[{ target: ".r", title: "The row", body: "One" }]} onClose={() => {}} />
      </>,
    );
    const card = screen.getByRole("dialog");
    expect(card.style.left).toBe("256px");
    expect(card.style.top).toBe("388px");
    vi.unstubAllGlobals();
  });
});

describe("Tour", () => {
  it("rings the step's target and Back returns to the previous step", async () => {
    const box = { x: 10, y: 20, top: 20, left: 10, width: 100, height: 30, bottom: 50, right: 110, toJSON: () => ({}) } as DOMRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(box);
    const { container } = render(<Host />);
    const ring = container.ownerDocument.querySelector<HTMLElement>(".tour-ring");
    expect(ring).not.toBeNull();
    expect(ring!.style.width).toBe("108px");
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Step 2 of 2")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByText("Step 1 of 2")).toBeInTheDocument();
  });

  it("auto-opens when unseen, steps through, Skip marks seen and it stays closed on remount", async () => {
    const { unmount } = render(<Host />);
    expect(screen.getByText("Step 1 of 2")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Step 2 of 2")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Skip tour" }));
    expect(screen.queryByText("Step 2 of 2")).toBeNull();
    expect(localStorage.getItem("boothsync:tour:t1")).not.toBeNull();
    unmount();
    render(<Host />);
    expect(screen.queryByText("Step 1 of 2")).toBeNull();
  });
  it("auto-open leaves focus alone; Esc closes and marks seen; start() focuses the card", async () => {
    render(<Host />);
    expect(screen.getByRole("button", { name: "Next" })).not.toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByText("Step 1 of 2")).toBeNull();
    expect(localStorage.getItem("boothsync:tour:t1")).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Replay" }));
    expect(screen.getByRole("button", { name: "Next" })).toHaveFocus();
  });
  it("does not block clicks elsewhere", async () => {
    const fn = vi.fn();
    render(
      <>
        <button type="button" onClick={fn}>
          Elsewhere
        </button>
        <Host />
      </>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Elsewhere" }));
    expect(fn).toHaveBeenCalled();
    expect(screen.getByText("Step 1 of 2")).toBeInTheDocument();
  });
  it("still works when localStorage throws", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    render(<Host />);
    expect(screen.getByText("Step 1 of 2")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Skip tour" }));
    expect(screen.queryByText("Step 1 of 2")).toBeNull();
  });
});

import { placeCard } from "./Tour";

describe("placeCard (the tour card sits beside its target, not on the rows under it)", () => {
  const vw = 1440;
  const vh = 900;
  it("a panel on the right: the card goes in the free space to its left, level with it", () => {
    expect(placeCard({ top: 200, bottom: 360, left: 1100, right: 1400 }, 280, 120, vw, vh)).toEqual({ top: 200, left: 1100 - 12 - 280 });
  });
  it("a panel on the left: the card goes to its right", () => {
    expect(placeCard({ top: 200, bottom: 360, left: 24, right: 344 }, 280, 120, vw, vh)).toEqual({ top: 200, left: 344 + 12 });
  });
  it("a full-width row: above it, so the rows under it stay readable", () => {
    expect(placeCard({ top: 700, bottom: 740, left: 24, right: 1080 }, 280, 120, vw, vh)).toEqual({ top: 700 - 8 - 120, left: 24 });
  });
  it("a row at the very top: below it; and the card never leaves the window", () => {
    expect(placeCard({ top: 40, bottom: 80, left: 24, right: 1080 }, 280, 120, vw, vh)).toEqual({ top: 88, left: 24 });
    const p = placeCard({ top: 880, bottom: 1200, left: 1300, right: 1430 }, 280, 120, vw, vh);
    expect(p.top).toBeLessThanOrEqual(vh - 120 - 8);
    expect(p.left).toBeGreaterThanOrEqual(8);
  });
});
