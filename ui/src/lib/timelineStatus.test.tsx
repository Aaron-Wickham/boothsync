import { act, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { describe, expect, it } from "vitest";
import { TimelineStatusProvider, useSetTimelineStatus, useTimelineStatus, type TimelineStatus } from "./timelineStatus";

describe("TimelineStatusProvider", () => {
  it("a writer that only holds the setter is not re-rendered by its own writes; readers are", () => {
    let writerRenders = 0;
    let set: (p: Partial<TimelineStatus>) => void = () => {};
    function Writer() {
      writerRenders++;
      const s = useSetTimelineStatus();
      useEffect(() => {
        set = s;
      }, [s]);
      return null;
    }
    function Reader() {
      const { dropsProgress } = useTimelineStatus();
      return <span data-testid="todo">{dropsProgress ? String(dropsProgress.todo) : "unknown"}</span>;
    }
    render(
      <TimelineStatusProvider projectId="p1">
        <Writer />
        <Reader />
      </TimelineStatusProvider>,
    );
    const before = writerRenders;
    const first = set;
    act(() => set({ dropsProgress: { done: false, todo: 4 } }));
    expect(screen.getByTestId("todo")).toHaveTextContent("4");
    act(() => set({ dropsProgress: { done: true, todo: 0 } }));
    expect(screen.getByTestId("todo")).toHaveTextContent("0");
    expect(writerRenders).toBe(before);
    expect(set).toBe(first); // stable
  });
});
