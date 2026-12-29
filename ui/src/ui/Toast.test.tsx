import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider, toastLift, useToast } from "./Toast";

function Demo({ onUndo, ms }: { onUndo?: () => void; ms?: number }) {
  const toast = useToast();
  return (
    <button type="button" onClick={() => toast("Cut locked.", { action: onUndo && { label: "Undo", onClick: onUndo }, ms })}>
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
    expect(region).toHaveTextContent("Cut locked.");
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
    expect(screen.queryByText("Cut locked.")).toBeNull();
  });

  it("a fourth message pushes out the oldest plain one, never one with an Undo", () => {
    function Three() {
      const toast = useToast();
      return (
        <>
          <button onClick={() => toast("Drop removed.", { action: { label: "Undo", onClick: () => {} } })}>Remove</button>
          {["One", "Two", "Three"].map((m) => <button key={m} onClick={() => toast(`${m} saved.`)}>{m}</button>)}
        </>
      );
    }
    render(<ToastProvider><Three /></ToastProvider>);
    for (const name of ["Remove", "One", "Two", "Three"]) fireEvent.click(screen.getByRole("button", { name }));
    expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
    expect(screen.queryByText("One saved.")).toBeNull();
    expect(screen.getByText("Three saved.")).toBeInTheDocument();
  });

  it("a mouseleave without a mouseenter does not leave a second timer running", () => {
    render(
      <ToastProvider>
        <Demo ms={2000} />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Fire" }));
    const toast = screen.getByText("Cut locked.").closest(".toast")!;
    fireEvent.mouseLeave(toast);
    fireEvent.mouseEnter(toast);
    act(() => vi.advanceTimersByTime(10000));
    expect(screen.getByText("Cut locked.")).toBeInTheDocument();
  });

  it("the toast leaves after ms; hovering pauses it", () => {
    render(
      <ToastProvider>
        <Demo ms={2000} />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Fire" }));
    act(() => vi.advanceTimersByTime(1500));
    const toast = screen.getByText("Cut locked.").closest(".toast")!;
    fireEvent.mouseEnter(toast);
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByText("Cut locked.")).toBeInTheDocument();
    fireEvent.mouseLeave(toast);
    act(() => vi.advanceTimersByTime(499));
    expect(screen.getByText("Cut locked.")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByText("Cut locked.")).toBeNull();
  });

  it("defaults to 5000 ms", () => {
    render(
      <ToastProvider>
        <Demo />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Fire" }));
    act(() => vi.advanceTimersByTime(4999));
    expect(screen.getByText("Cut locked.")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByText("Cut locked.")).toBeNull();
  });

  it("× dismisses it; at most three show, the oldest goes first", () => {
    render(
      <ToastProvider>
        <Demo />
      </ToastProvider>,
    );
    const region = document.querySelector(".toast-region")!;
    for (let i = 0; i < 4; i++) fireEvent.click(screen.getByRole("button", { name: "Fire" }));
    expect(region.querySelectorAll(".toast")).toHaveLength(3);
    fireEvent.click(screen.getAllByRole("button", { name: "Dismiss" })[0]);
    expect(region.querySelectorAll(".toast")).toHaveLength(2);
  });

  it("sits in the bottom right corner, just above a side panel's button row there", async () => {
    const foot = document.createElement("div");
    foot.className = "drops-foot";
    document.body.appendChild(foot);
    const rect = (r: Partial<DOMRect>) => vi.spyOn(foot, "getBoundingClientRect").mockReturnValue({ width: 300, height: 52, ...r } as DOMRect);
    rect({ right: window.innerWidth, bottom: window.innerHeight, top: window.innerHeight - 52 });
    expect(toastLift()).toBe(52 + 8);
    rect({ right: window.innerWidth - 400, bottom: window.innerHeight, top: window.innerHeight - 52 }); // not in the corner
    expect(toastLift()).toBe(16);
    render(
      <ToastProvider>
        <Demo />
      </ToastProvider>,
    );
    rect({ right: window.innerWidth, bottom: window.innerHeight, top: window.innerHeight - 52 });
    fireEvent.click(screen.getByRole("button", { name: "Fire" }));
    expect(document.querySelector<HTMLElement>(".toast-region")!.style.bottom).toBe("60px");
    // another step with no footer there, while the toast is up
    foot.remove();
    await act(async () => {}); // the change is told after the step is drawn
    expect(document.querySelector<HTMLElement>(".toast-region")!.style.bottom).toBe("16px");
    foot.remove();
  });
});

describe("Toast, keyboard and early dismissal", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("keyboard focus inside it pauses it, as hovering does; it goes on when focus leaves", () => {
    render(
      <ToastProvider>
        <Demo ms={2000} onUndo={() => {}} />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Fire" }));
    act(() => vi.advanceTimersByTime(1500));
    const undo = screen.getByRole("button", { name: "Undo" });
    act(() => undo.focus());
    act(() => vi.advanceTimersByTime(10000));
    expect(screen.getByText("Cut locked.")).toBeInTheDocument();
    // moving between its own buttons keeps it held
    act(() => screen.getByRole("button", { name: "Dismiss" }).focus());
    act(() => vi.advanceTimersByTime(10000));
    expect(screen.getByText("Cut locked.")).toBeInTheDocument();
    act(() => screen.getByRole("button", { name: "Fire" }).focus());
    act(() => vi.advanceTimersByTime(499));
    expect(screen.getByText("Cut locked.")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByText("Cut locked.")).toBeNull();
  });

  it("hover and focus together: it waits until both are gone", () => {
    render(
      <ToastProvider>
        <Demo ms={1000} onUndo={() => {}} />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Fire" }));
    const toast = screen.getByText("Cut locked.").closest(".toast")!;
    fireEvent.mouseEnter(toast);
    act(() => screen.getByRole("button", { name: "Undo" }).focus());
    fireEvent.mouseLeave(toast);
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByText("Cut locked.")).toBeInTheDocument();
  });

  it("the caller can take its toast away early", () => {
    let dismiss = () => {};
    function Caller() {
      const toast = useToast();
      return (
        <button type="button" onClick={() => (dismiss = toast("Drop removed", { action: { label: "Undo", onClick: () => {} } }))}>
          Remove
        </button>
      );
    }
    render(
      <ToastProvider>
        <Caller />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(screen.getByText("Drop removed")).toBeInTheDocument();
    act(() => dismiss());
    expect(screen.queryByText("Drop removed")).toBeNull();
  });
});
