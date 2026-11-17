import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider, useToast } from "./Toast";

function Demo({ onUndo, ms }: { onUndo?: () => void; ms?: number }) {
  const toast = useToast();
  return (
    <button type="button" onClick={() => toast("Shot locked.", { action: onUndo && { label: "Undo", onClick: onUndo }, ms })}>
      Fire
    </button>
  );
}

describe("Toast", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("the message appears in the live region", () => {
    render(
      <ToastProvider>
        <Demo />
      </ToastProvider>,
    );
    const region = document.querySelector(".toast-region")!;
    // always present (announced on change), and no role: screens keep their own role="status" unique
    expect(region).toHaveAttribute("aria-live", "polite");
    expect(region).not.toHaveAttribute("aria-atomic");
    expect(region).not.toHaveAttribute("role");
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Fire" }));
    expect(region).toHaveTextContent("Shot locked.");
    expect(region.querySelector(".toast")).toHaveAttribute("aria-atomic", "true");
  });

  it("the action button calls back", () => {
    const onUndo = vi.fn();
    render(
      <ToastProvider>
        <Demo onUndo={onUndo} />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Fire" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Shot locked.")).toBeNull();
  });

  it("a mouseleave without a mouseenter does not leave a second timer running", () => {
    render(
      <ToastProvider>
        <Demo ms={2000} />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Fire" }));
    const toast = screen.getByText("Shot locked.").closest(".toast")!;
    fireEvent.mouseLeave(toast);
    fireEvent.mouseEnter(toast);
    act(() => vi.advanceTimersByTime(10000));
    expect(screen.getByText("Shot locked.")).toBeInTheDocument();
  });

  it("the toast leaves after ms; hovering pauses it", () => {
    render(
      <ToastProvider>
        <Demo ms={2000} />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Fire" }));
    act(() => vi.advanceTimersByTime(1500));
    const toast = screen.getByText("Shot locked.").closest(".toast")!;
    fireEvent.mouseEnter(toast);
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByText("Shot locked.")).toBeInTheDocument();
    fireEvent.mouseLeave(toast);
    act(() => vi.advanceTimersByTime(499));
    expect(screen.getByText("Shot locked.")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByText("Shot locked.")).toBeNull();
  });

  it("defaults to 5000 ms", () => {
    render(
      <ToastProvider>
        <Demo />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Fire" }));
    act(() => vi.advanceTimersByTime(4999));
    expect(screen.getByText("Shot locked.")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByText("Shot locked.")).toBeNull();
  });
});
