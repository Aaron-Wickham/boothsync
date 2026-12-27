import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOADING_AFTER_MS, SLOW_AFTER_MS, useSlowLoad } from "../lib/useSlowLoad";
import { SLOW_MS, SlowNote } from "./SlowNote";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());
const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

describe("a long wait says so", () => {
  it("SlowNote is silent at first, then says why", () => {
    render(<SlowNote />);
    pass(SLOW_MS - 1);
    expect(screen.queryByRole("status")).toBeNull();
    pass(1);
    expect(screen.getByRole("status")).toHaveTextContent("Still loading. Your Mac is busy.");
  });
  it("useSlowLoad: nothing, then loading, then slow; another picture starts it again, and a loaded one ends it", () => {
    function Wait({ on, id }: { on: boolean; id: string }) {
      return <p>{useSlowLoad(on, id) ?? "none"}</p>;
    }
    const { rerender } = render(<Wait on id="a" />);
    expect(screen.getByText("none")).toBeInTheDocument();
    pass(LOADING_AFTER_MS);
    expect(screen.getByText("loading")).toBeInTheDocument();
    pass(SLOW_AFTER_MS);
    expect(screen.getByText("slow")).toBeInTheDocument();
    rerender(<Wait on id="b" />);
    expect(screen.getByText("none")).toBeInTheDocument();
    pass(LOADING_AFTER_MS);
    rerender(<Wait on={false} id="b" />);
    expect(screen.getByText("none")).toBeInTheDocument();
  });
});
