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

describe("Tour", () => {
  it("auto-opens when unseen, steps through, Skip marks seen and it stays closed on remount", async () => {
    const { unmount } = render(<Host />);
    expect(screen.getByText("1 of 2")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("2 of 2")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Skip tour" }));
    expect(screen.queryByText("2 of 2")).toBeNull();
    expect(localStorage.getItem("setcut:tour:t1")).not.toBeNull();
    unmount();
    render(<Host />);
    expect(screen.queryByText("1 of 2")).toBeNull();
  });
  it("auto-open leaves focus alone; Esc closes and marks seen; start() focuses the card", async () => {
    render(<Host />);
    expect(screen.getByRole("button", { name: "Next" })).not.toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByText("1 of 2")).toBeNull();
    expect(localStorage.getItem("setcut:tour:t1")).not.toBeNull();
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
    expect(screen.getByText("1 of 2")).toBeInTheDocument();
  });
  it("still works when localStorage throws", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    render(<Host />);
    expect(screen.getByText("1 of 2")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Skip tour" }));
    expect(screen.queryByText("1 of 2")).toBeNull();
  });
});
