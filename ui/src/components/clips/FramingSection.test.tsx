import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { FramingTarget } from "../../lib/useVerticalMonitor";
import { FALLBACK_NOTE, findPeopleTime, FramingSection } from "./FramingSection";

const target = (over: Partial<FramingTarget> = {}): FramingTarget => ({
  cameraId: "c2",
  cameraLabel: "GOPRO 2",
  footageS: 33 * 60,
  camera: { mode: "fixed", x: 0.5 },
  cut: null,
  framing: { mode: "fixed", x: 0.5 },
  people: "none",
  fallback: false,
  picked: false,
  canPick: true,
  noProxy: null,
  strip: { left: 0.34, width: 0.32 },
  ...over,
});

function mount(t: FramingTarget, blocked: string | null = null) {
  const fns = { onMode: vi.fn(), onStep: vi.fn(), onBack: vi.fn(), onFindPeople: vi.fn() };
  render(<FramingSection target={t} chip={{ n: 2, color: "#7AA2FF", reuse: false }} note="Dragging the picture frames GOPRO 2 in every clip." blocked={blocked} {...fns} />);
  return fns;
}

describe("FramingSection", () => {
  it("frames the camera: Fixed | Follow the DJ (the window is dragged on the video), the note is the heading's tip", () => {
    const f = mount(target());
    expect(screen.queryByText("· for every clip")).toBeNull();
    expect(screen.getByRole("radio", { name: "Fixed" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("radio", { name: "Follow the DJ" }));
    expect(f.onMode).toHaveBeenCalledWith("follow");
    expect(screen.queryByRole("button", { name: /Move the window/ })).toBeNull();
    expect(screen.queryByText("Dragging the picture frames GOPRO 2 in every clip.")).toBeNull();
    expect(screen.getByRole("heading", { name: "Framing" })).toHaveAttribute("title", "Dragging the picture frames GOPRO 2 in every clip.");
    expect(screen.queryByText(/This cut/)).toBeNull();
  });

  it("Follow without people data offers to find them and says the clip is framed Fixed", () => {
    const f = mount(target({ framing: { mode: "follow", x: 0.5 }, fallback: true }));
    fireEvent.click(screen.getByRole("button", { name: "Find people in GOPRO 2's footage, about 40 s" }));
    expect(f.onFindPeople).toHaveBeenCalled();
    expect(screen.getByText(FALLBACK_NOTE)).toBeInTheDocument();
  });

  it("Follow the DJ offers to pick them in the picture, and to forget the pick", () => {
    const fns = { onMode: vi.fn(), onStep: vi.fn(), onBack: vi.fn(), onFindPeople: vi.fn(), onPicking: vi.fn(), onUnpick: vi.fn() };
    const draw = (over: Partial<FramingTarget>, picking = false) => <FramingSection target={target(over)} chip={null} note="" blocked={null} picking={picking} {...fns} />;
    const { rerender } = render(draw({}));
    expect(screen.queryByRole("button", { name: /Pick/ })).toBeNull(); // Fixed
    const follow = { framing: { mode: "follow", x: 0.5 } } as const;
    rerender(draw(follow));
    fireEvent.click(screen.getByRole("button", { name: "Wrong person? Pick the DJ" }));
    expect(fns.onPicking).toHaveBeenLastCalledWith(true);
    rerender(draw(follow, true));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(fns.onPicking).toHaveBeenLastCalledWith(false);
    rerender(draw({ ...follow, picked: true }));
    fireEvent.click(screen.getByRole("button", { name: "Clear pick" }));
    expect(fns.onUnpick).toHaveBeenCalled();
    rerender(draw({ ...follow, canPick: false }));
    expect(screen.getByRole("button", { name: "Wrong person? Pick the DJ" })).toBeDisabled();
    rerender(draw({ ...follow, fallback: true }));
    expect(screen.queryByRole("button", { name: /Pick/ })).toBeNull();
  });

  it("a recording without a proxy says so in place of the usual note", () => {
    mount(target({ framing: { mode: "follow", x: 0.5 }, fallback: true, noProxy: "GOPRO 2 has no preview yet, so the frame stays still." }));
    expect(screen.getByRole("status")).toHaveTextContent("GOPRO 2 has no preview yet, so the frame stays still.");
    expect(screen.queryByText(FALLBACK_NOTE)).toBeNull();
  });

  it("the time it says comes from the camera's footage: 1 s a minute, up to the next 10 s, or the next minute", () => {
    expect(findPeopleTime(0)).toBe("about 10 s");
    expect(findPeopleTime(5 * 60)).toBe("about 10 s");
    expect(findPeopleTime(33 * 60)).toBe("about 40 s");
    expect(findPeopleTime(33 * 60 + 1)).toBe("about 40 s");
    expect(findPeopleTime(59 * 60)).toBe("about 60 s");
    expect(findPeopleTime(60 * 60)).toBe("about 1 min");
    expect(findPeopleTime(90 * 60)).toBe("about 2 min");
  });

  it("while people are being found it says so, with no button", () => {
    mount(target({ framing: { mode: "follow", x: 0.5 }, fallback: true, people: "running" }));
    expect(screen.getByText(`Finding people in GOPRO 2's footage… ${FALLBACK_NOTE}`)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Find people/ })).toBeNull();
  });

  it("at a cut: This cut, and Back to the camera's once it has its own", () => {
    const own = { mode: "fixed" as const, x: 0.3 };
    const f = mount(target({ cut: { name: "Cut 5", own }, framing: own }));
    expect(screen.getByText("This cut")).toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: "This cut's framing mode" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to GOPRO 2's" }));
    expect(f.onBack).toHaveBeenCalled();
  });

  it("a cut without its own framing has no Back button", () => {
    mount(target({ cut: { name: "Cut 5", own: null } }));
    expect(screen.queryByRole("button", { name: /Back to/ })).toBeNull();
    expect(screen.getByText("This cut follows it")).toBeInTheDocument();
  });

  it("is off with the reason while framing can't change", () => {
    mount(target(), "The engine isn't running.");
    expect(screen.getByRole("radio", { name: "Fixed" })).toBeDisabled();
    expect(screen.getByText("The engine isn't running.")).toBeInTheDocument();
  });

  it("says a failed request plainly, with Details and Try again", () => {
    const retry = vi.fn();
    render(
      <FramingSection target={target()} chip={null} note="" blocked={null} onMode={vi.fn()} onStep={vi.fn()} onBack={vi.fn()} onFindPeople={vi.fn()} problem={{ text: "Couldn't start finding people.", detail: "queue full", retry }} />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't start finding people.");
    expect(screen.getByText("Details")).toBeInTheDocument();
    expect(screen.getByText("queue full")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalled();
  });

  it("a refusal has no Try again", () => {
    render(
      <FramingSection target={target()} chip={null} note="" blocked={null} onMode={vi.fn()} onStep={vi.fn()} onBack={vi.fn()} onFindPeople={vi.fn()} problem={{ text: "Couldn't change the framing.", detail: null, retry: null }} />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't change the framing.");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
});
