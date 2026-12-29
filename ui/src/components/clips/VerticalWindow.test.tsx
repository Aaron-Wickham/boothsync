import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Framing, PeopleSamples, Project, Shot } from "../../api/types";
import { CLIP_FRAME, clampX, fit } from "../../lib/framing";
import { ProgramFx } from "../../lib/useProgramEffects";
import type { FramingHook } from "../../lib/useFraming";
import { CHANGE_FAILED, CUT_FRAMING_LABEL, FIND_FAILED, NOBODY_TEXT, PICK_LABEL, UNPICK_LABEL, useVerticalMonitor as useMonitorHook, type MonitorView } from "../../lib/useVerticalMonitor";
import { PlayheadStore } from "../../lib/playhead";
import { cutFollowPath, downToTile, pathX, pictureSpan, pictureToTile, stepX, tileToPicture, windowAt } from "../../lib/verticalWindow";
import { EITHER_TIP, PICK_TIP, VerticalWindow } from "./VerticalWindow";

vi.mock("../../api/client", async (orig) => {
  const real = await orig<typeof import("../../api/client")>();
  return { ...real, api: { peopleSamples: vi.fn() } };
});
import { quiet } from "../../test/quiet";
import { api, ApiError } from "../../api/client";

const W = 5312;
const H = 2988; // GoPro 5.3K 16:9, as framing.test.ts
const close = (a: number, b: number) => expect(a).toBeCloseTo(b, 9);

describe("the window on the tile (the clamp numbers of framing.test.ts)", () => {
  it("sits at the slider and is 1080 sequence px wide", () => {
    const g = windowAt(0.4, 1, W, H);
    close(g.width, 1080 / (5312 * fit(W, H)));
    close(g.width, 0.31640625);
    close(g.centre, 0.4);
    close(g.left, 0.4 - 0.31640625 / 2);
    expect(g.offset).toBe(0);
  });

  it("stops at the picture's edge", () => {
    const g = windowAt(0, 1, W, H);
    close(g.centre, 0.158203125);
    close(g.left, 0);
    close(windowAt(1, 1, W, H).left + windowAt(1, 1, W, H).width, 1);
  });

  it("holds still while Motion zooms, the picture moving under it as Premiere's Position does", () => {
    const g = windowAt(0, 1.12, W, H);
    close(g.centre, 0.158203125); // the window stays where it was at zoom 1
    close(g.x, clampX(0, W, H, 1.12)); // and shows the picture further out
    expect(g.x).toBeLessThan(0.158203125);
    close(pictureToTile(g.x, g, 1.12, pictureSpan(W, H)), g.centre);
    close(windowAt(0.4, 1.12, W, H).offset, 0); // away from the edges only the zoom changes
  });

  it("frames a 9:16 or 4:3 picture by its full height", () => {
    const tall = windowAt(0.1, 1, 1080, 1920);
    close(tall.centre, 0.5);
    close(tall.width, pictureSpan(1080, 1920).width);
    const four = windowAt(0.5, 1, 4000, 3000);
    close(pictureSpan(4000, 3000).width, 0.75);
    close(four.width, 0.75 * (1080 / (4000 * fit(4000, 3000))));
  });

  it("◀ ▶ step 0.02 and stop at the edge", () => {
    expect(stepX(0.5, 1, W, H)).toBe(0.52);
    expect(stepX(0.5, -1, W, H)).toBe(0.48);
    close(stepX(0.16, -1, W, H), 0.1582);
  });
});

describe("ProgramFx with a clip's frame", () => {
  it("zooms around the window's centre and moves the picture by the offset", () => {
    const fx = new ProgramFx();
    const box = document.createElement("div");
    fx.register("c1", { box });
    const shot = { start: 0, end: 10, effects: [{ kind: "motion", start: 0, end: 10, scale_from: 1.2, scale_to: 1.2 }] } as unknown as Shot;
    fx.setContext({ enabled: true, shot, cameraId: "c1", frame: (_s, _t, scale) => ({ offset: -0.05 * scale, centre: 0.25 }) });
    fx.tick(5);
    expect(box.style.transform).toBe("translateX(-6%) scale(1.2)");
    expect(box.style.transformOrigin).toBe("25% 50%");
    fx.setContext({ enabled: true, shot, cameraId: "c1", frame: null });
    expect(box.style.transform).toBe("scale(1.2)");
    expect(box.style.transformOrigin).toBe("");
  });
});

const VIEW: MonitorView = {
  shape: "9:16",
  window: windowAt(0.4, 1, W, H),
  pic: pictureSpan(W, H),
  zoom: 1,
  followed: null,
  holding: false,
  people: [],
  whoAt: () => [], pointAt: (x, y) => ({ x, y }),
  dragNote: "Dragging the picture frames GOPRO 1 in every clip. Pick a cut first to nudge only that cut.",
  dragTip: "frames GOPRO 1 in every clip",
};

describe("VerticalWindow", () => {
  it("cuts the picture down to the window, and draws the phone buttons when asked", () => {
    const { rerender } = render(<VerticalWindow view={VIEW} phone={false} startX={0.4} xAfterDrag={(x) => x} onPreview={vi.fn()} onCommit={vi.fn()} blocked={null} />);
    const win = screen.getByTestId("vw-window");
    expect(parseFloat(win.style.left)).toBeCloseTo((0.4 - 0.31640625 / 2) * 100, 3);
    expect(parseFloat(win.style.width)).toBeCloseTo(31.640625, 3);
    expect(screen.queryByTestId("vw-phone-top")).toBeNull();
    rerender(<VerticalWindow view={VIEW} phone startX={0.4} xAfterDrag={(x) => x} onPreview={vi.fn()} onCommit={vi.fn()} blocked={null} />);
    expect(screen.getByTestId("vw-phone-top").style.height).toBe("14%");
    expect(screen.getByTestId("vw-phone-bottom").style.height).toBe("20%");
  });

  it("tells the picture box where to cut: held while the window is dragged, whole while picking", () => {
    const at = (left: number) => ({ ...VIEW, window: { ...VIEW.window, left } });
    const ui = (view: MonitorView) => (
      <div className="video-grid program" data-testid="box">
        <VerticalWindow view={view} phone={false} startX={0.4} xAfterDrag={(x, dx) => x + dx} onPreview={vi.fn()} onCommit={vi.fn()} blocked={null} />
      </div>
    );
    const { rerender } = render(ui(at(0.2)));
    const box = screen.getByTestId("box");
    expect(box.dataset.crop).toBe("on");
    expect(box.style.getPropertyValue("--crop-l")).toBe("0.2");
    const el = screen.getByTestId("vertical-window");
    el.getBoundingClientRect = () => ({ width: 1000, left: 0 }) as DOMRect;
    fireEvent.pointerDown(el, { clientX: 500, pointerId: 1, button: 0 });
    fireEvent.pointerMove(el, { clientX: 600, pointerId: 1 });
    rerender(ui(at(0.3)));
    expect(box.dataset.crop).toBe("drag");
    expect(box.style.getPropertyValue("--crop-l")).toBe("0.2"); // the picture stays put under the pointer
    fireEvent.pointerUp(el, { clientX: 600, pointerId: 1 });
    expect(box.dataset.crop).toBe("on");
    expect(box.style.getPropertyValue("--crop-l")).toBe("0.3");
  });

  it("drags: drawn while moving, sent once on release", () => {
    const onPreview = vi.fn();
    const onCommit = vi.fn();
    render(<VerticalWindow view={VIEW} phone={false} startX={0.4} xAfterDrag={(x, dx) => x + dx} onPreview={onPreview} onCommit={onCommit} blocked={null} />);
    const el = screen.getByTestId("vertical-window");
    el.getBoundingClientRect = () => ({ width: 1000, left: 0 }) as DOMRect;
    fireEvent.pointerDown(el, { clientX: 500, pointerId: 1, button: 0 });
    fireEvent.pointerMove(el, { clientX: 600, pointerId: 1 });
    expect(onPreview).toHaveBeenLastCalledWith(0.5);
    expect(screen.getByText("Drag frames GOPRO 1 in every clip")).toBeInTheDocument();
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.pointerUp(el, { clientX: 600, pointerId: 1 });
    expect(onCommit).toHaveBeenCalledWith(0.5);
  });

  it("Esc or a window that loses focus takes a drag back: nothing is sent, and Esc goes no further", () => {
    const screenKey = vi.fn();
    window.addEventListener("keydown", screenKey);
    for (const takeAway of [() => fireEvent.keyDown(document.body, { key: "Escape" }), () => fireEvent.blur(window)]) {
      const onPreview = vi.fn();
      const onCommit = vi.fn();
      const { unmount } = render(<VerticalWindow view={VIEW} phone={false} startX={0.4} xAfterDrag={(x, dx) => x + dx} onPreview={onPreview} onCommit={onCommit} blocked={null} />);
      const el = screen.getByTestId("vertical-window");
      el.getBoundingClientRect = () => ({ width: 1000, left: 0 }) as DOMRect;
      fireEvent.pointerDown(el, { clientX: 500, pointerId: 1, button: 0 });
      fireEvent.pointerMove(el, { clientX: 600, pointerId: 1 });
      takeAway();
      expect(onPreview).toHaveBeenLastCalledWith(null);
      expect(el).not.toHaveClass("dragging");
      fireEvent.pointerUp(el, { clientX: 600, pointerId: 1 });
      expect(onCommit).not.toHaveBeenCalled();
      unmount();
    }
    expect(screenKey).not.toHaveBeenCalled(); // the screen would have closed the clip
    window.removeEventListener("keydown", screenKey);
  });

  it("← → move the focused window a twentieth of the picture, sent at once; blocked, it takes no focus or keys", () => {
    const onCommit = vi.fn();
    const { rerender } = render(<VerticalWindow view={VIEW} phone={false} startX={0.4} xAfterDrag={(x, dx) => Math.round((x + dx) * 100) / 100} onPreview={vi.fn()} onCommit={onCommit} blocked={null} />);
    const el = screen.getByTestId("vertical-window");
    expect(el).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(el, { key: "ArrowRight" });
    fireEvent.keyDown(el, { key: "ArrowLeft" });
    fireEvent.keyDown(el, { key: "ArrowLeft", altKey: true });
    expect(onCommit.mock.calls).toEqual([[0.45], [0.35]]);
    rerender(<VerticalWindow view={VIEW} phone={false} startX={0.4} xAfterDrag={(x, dx) => x + dx} onPreview={vi.fn()} onCommit={onCommit} blocked="The engine isn't running." />);
    expect(el).toHaveAttribute("tabindex", "-1");
    fireEvent.keyDown(el, { key: "ArrowRight" });
    expect(onCommit).toHaveBeenCalledTimes(2);
  });

  it("is a slider: named for the shape and what a drag does, its value where the window sits; blocked, it says why", () => {
    const ui = (startX: number, blocked: string | null) => <VerticalWindow view={VIEW} phone={false} startX={startX} xAfterDrag={(x, dx) => x + dx} onPreview={vi.fn()} onCommit={vi.fn()} blocked={blocked} />;
    const { rerender } = render(ui(0.4, null));
    const el = screen.getByRole("slider", { name: `${VIEW.shape}. ${VIEW.dragNote}` });
    expect(el).toBe(screen.getByTestId("vertical-window"));
    expect(el).toHaveAttribute("aria-valuemin", "0");
    expect(el).toHaveAttribute("aria-valuemax", "100");
    expect(el).toHaveAttribute("aria-valuenow", "40");
    expect(el).toHaveAttribute("aria-valuetext", "40% across");
    expect(el).not.toHaveAttribute("aria-disabled");
    rerender(ui(0.45, "The engine isn't running."));
    expect(el).toHaveAccessibleName(`${VIEW.shape}. The engine isn't running.`);
    expect(el).toHaveAttribute("aria-valuenow", "45");
    expect(el).toHaveAttribute("aria-disabled", "true");
  });

  it("shows who is followed, and says so when nobody is there", () => {
    const { rerender } = render(
      <VerticalWindow view={{ ...VIEW, followed: { left: 0.3, top: 0.2, width: 0.05, height: 0.3 } }} phone={false} startX={0.4} xAfterDrag={(x) => x} onPreview={vi.fn()} onCommit={vi.fn()} blocked={null} />,
    );
    expect(screen.getByText("Following the DJ")).toBeInTheDocument();
    rerender(<VerticalWindow view={{ ...VIEW, holding: true }} phone={false} startX={0.4} xAfterDrag={(x) => x} onPreview={vi.fn()} onCommit={vi.fn()} blocked={null} />);
    expect(within(screen.getByRole("slider")).getByText(NOBODY_TEXT)).toBeInTheDocument();
    expect(screen.queryByText("Following the DJ")).toBeNull();
  });
});

describe("VerticalWindow with nobody there", () => {
  it("says so from outside the slider, in a status that was there before the words", () => {
    const ui = (holding: boolean) => <VerticalWindow view={{ ...VIEW, holding }} phone={false} startX={0.4} xAfterDrag={(x) => x} onPreview={vi.fn()} onCommit={vi.fn()} blocked={null} />;
    const { rerender } = render(ui(false));
    const status = screen.getByRole("status");
    expect(status).toBeEmptyDOMElement();
    expect(screen.getByRole("slider")).not.toContainElement(status);
    rerender(ui(true));
    expect(screen.getByRole("status")).toBe(status);
    expect(status).toHaveTextContent(NOBODY_TEXT);
    rerender(ui(false));
    expect(status).toBeEmptyDOMElement();
  });
});

describe("VerticalWindow while picking the DJ", () => {
  const people = [
    { left: 0.2, top: 0.3, width: 0.1, height: 0.5, at: { x: 0.25, y: 0.35 } },
    { left: 0.6, top: 0.2, width: 0.2, height: 0.7, at: { x: 0.7, y: 0.3 } },
  ];
  const picking = (onPick = vi.fn(), onPickEnd = vi.fn(), onCommit = vi.fn(), whoAt: MonitorView["whoAt"] = () => []) => {
    render(<VerticalWindow view={{ ...VIEW, people, whoAt }} phone={false} startX={0.4} xAfterDrag={(x) => x} onPreview={vi.fn()} onCommit={onCommit} blocked={null} picking onPick={onPick} onPickEnd={onPickEnd} />);
    const el = screen.getByTestId("vertical-window");
    el.getBoundingClientRect = () => ({ width: 1000, height: 500, left: 0, top: 0 }) as DOMRect;
    return { el, onPick, onPickEnd, onCommit };
  };

  it("a click picks the point clicked, on a person or on someone the look missed", () => {
    const { el, onPick, onCommit } = picking();
    fireEvent.click(screen.getByRole("button", { name: "Person 2 of 2, from the left" }), { clientX: 720, clientY: 150, detail: 1 });
    expect(onPick).toHaveBeenLastCalledWith({ x: 0.72, y: 0.3 });
    fireEvent.click(el, { clientX: 450, clientY: 250, detail: 1 });
    expect(onPick).toHaveBeenLastCalledWith({ x: 0.45, y: 0.5 });
    expect(onPick).toHaveBeenCalledTimes(2);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("works from the keyboard: the first person is focused, Enter picks their head, Esc stops", () => {
    const { onPick, onPickEnd } = picking();
    const first = screen.getByRole("button", { name: "Person 1 of 2, from the left" });
    expect(first).toHaveFocus();
    fireEvent.click(first, { detail: 0 }); // Enter or Space
    expect(onPick.mock.calls).toEqual([[{ x: 0.25, y: 0.35 }]]);
    fireEvent.keyDown(first, { key: "Escape" });
    expect(onPickEnd).toHaveBeenCalledTimes(1);
  });

  it("a click that could be on either of two asks which, and takes the head of the one clicked", () => {
    const { el, onPick, onPickEnd } = picking(undefined, undefined, undefined, () => [people[1], people[0]]);
    fireEvent.click(el, { clientX: 500, clientY: 250, detail: 1 });
    expect(onPick).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent(EITHER_TIP);
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["The one on the left", "The one on the right"]);
    fireEvent.keyDown(screen.getByRole("button", { name: "The one on the left" }), { key: "Escape" }); // back to everyone
    expect(onPickEnd).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent(PICK_TIP);
    fireEvent.click(el, { clientX: 500, clientY: 250, detail: 1 });
    fireEvent.click(screen.getByRole("button", { name: "The one on the right" }), { clientX: 700, clientY: 150, detail: 1 });
    expect(onPick.mock.calls).toEqual([[{ x: 0.7, y: 0.3 }]]);
  });
});

/** ten minutes with one person, the DJ, at x(sample) */
const seen = (x: (i: number) => number): PeopleSamples => {
  const at = Array.from({ length: 600 * 4 }, (_, i) => x(i));
  return {
    rate: 4,
    lag: 0,
    samples: at.map((v) => [{ x: v, w: 0.1, h: 0.4, conf: 0.9, y: 0.5, fx: v, fy: 0.35 }]),
    track: at.map((v) => [v, 0.35, v, 0.5, 0.1, 0.4]),
  };
};

// ---- where a framing change goes: the camera's at Whole clip, the cut's own at a cut ----

const project = {
  cameras: [
    {
      id: "c1", label: "GOPRO 1", role: "dj", motion: "fixed",
      recordings: [{ id: "r1", files: [], media: [{ width: W, height: H }], duration_s: 600, offline: false, proxy_path: "p", warnings: [], color_override: null }],
    },
  ],
  sync: { r1: { offset_s: 0, drift_ppm: 0, nudge_s: 0 } },
} as unknown as Pick<Project, "cameras" | "sync">;
const shot = (start: number, end: number, over: Partial<Shot> = {}): Shot =>
  ({ start, end, camera_id: "c1", recording_id: "r1", locked: false, part_id: null, cut: "beat", alive: 1, flags: [], effects: [], ...over }) as Shot;
const SHOTS = [shot(100, 110), shot(110, 120)];

function fakeFraming(framing: Record<string, Framing> = { c1: { mode: "fixed", x: 0.5 } }, people: FramingHook["people"] = { c1: "none" }): FramingHook {
  return { framing, people, frame: CLIP_FRAME, noProxy: {}, set: vi.fn().mockResolvedValue(true), findPeople: vi.fn().mockResolvedValue(true) } as unknown as FramingHook;
}

/** the hook as the tests call it: at playhead time `t`, with the monitor drawn there at zoom `zoom` */
function useVerticalMonitor(a: Omit<Parameters<typeof useMonitorHook>[0], "playhead"> & { t: number; zoom: number }) {
  const { t, zoom, ...rest } = a;
  const [playhead] = useState(() => new PlayheadStore(t));
  playhead.set(t);
  const v = useMonitorHook({ ...rest, playhead });
  return { ...v, monitor: v.monitorAt(t, zoom) };
}

function mount(level: Parameters<typeof useVerticalMonitor>[0]["level"], framing = fakeFraming(), t = 105) {
  const applyOps = vi.fn().mockResolvedValue(true);
  const hook = renderHook(() =>
    useVerticalMonitor({ projectId: "p1", on: true, project, clip: { start: 100, end: 120 }, fps: 30, shot: shotAt(t), t, zoom: 1, clipShots: SHOTS, level, framing, applyOps }),
  );
  return { hook, applyOps, framing };
}
const shotAt = (t: number) => SHOTS.find((s) => t >= s.start && t < s.end) ?? null;

describe("useVerticalMonitor", () => {
  it("a drag at Whole clip frames the camera for every clip", async () => {
    const { hook, applyOps, framing } = mount({ kind: "set" });
    expect(hook.result.current.monitor?.dragNote).toBe("Dragging the picture frames GOPRO 1 in every clip. Pick a cut first to nudge only that cut.");
    await act(() => hook.result.current.setX(0.3));
    expect(framing.set).toHaveBeenCalledWith("c1", { x: 0.3 });
    expect(applyOps).not.toHaveBeenCalled();
  });

  it("a drag at a cut sends set_framing for that cut (which locks it)", async () => {
    const { hook, applyOps, framing } = mount({ kind: "cut", t: 110 }, fakeFraming(), 115);
    expect(hook.result.current.monitor?.dragNote).toBe("Dragging the picture frames Cut 2 only.");
    await act(() => hook.result.current.setX(0.3));
    expect(applyOps).toHaveBeenCalledWith([{ op: "set_framing", t: 110, framing: { mode: "fixed", x: 0.3 } }], CUT_FRAMING_LABEL);
    expect(framing.set).not.toHaveBeenCalled();
    await act(() => hook.result.current.back());
    expect(applyOps).toHaveBeenLastCalledWith([{ op: "set_framing", t: 110, framing: null }], expect.any(String));
  });

  it("Follow without people data is framed Fixed, and the panel offers to find people", async () => {
    vi.mocked(api.peopleSamples).mockReset().mockRejectedValue(new ApiError(404, "no_people"));
    const { hook } = mount({ kind: "set" }, fakeFraming({ c1: { mode: "follow", x: 0.3 } }));
    expect(hook.result.current.target?.fallback).toBe(true);
    close(hook.result.current.monitor!.window.centre, 0.3);
    // the recording's own data is asked for whatever the camera says (the export follows per recording)
    await waitFor(() => expect(api.peopleSamples).toHaveBeenCalledWith("p1", "r1"));
    expect(hook.result.current.target?.fallback).toBe(true);
    expect(hook.result.current.target?.noProxy).toBeNull();
  });

  it("follows a recording with its own people data while the camera's other recordings have none, as the export", async () => {
    const samples = seen(() => 0.7);
    vi.mocked(api.peopleSamples).mockReset().mockResolvedValue(samples);
    const { hook } = mount({ kind: "set" }, fakeFraming({ c1: { mode: "follow", x: 0.3 } }, { c1: "none" }), 108);
    await waitFor(() => expect(hook.result.current.monitor?.followed).not.toBeNull());
    expect(hook.result.current.target?.fallback).toBe(false);
  });

  it("a 404 frames that recording Fixed even when the camera reads done, and is asked again when the people state moves", async () => {
    vi.mocked(api.peopleSamples).mockReset().mockRejectedValue(new ApiError(404, "no_people"));
    const args = (f: FramingHook) => ({ projectId: "p1", on: true, project, clip: { start: 100, end: 120 }, fps: 30, shot: shotAt(108), t: 108, zoom: 1, clipShots: SHOTS, level: { kind: "set" } as const, framing: f, applyOps: vi.fn() });
    const done = fakeFraming({ c1: { mode: "follow", x: 0.3 } }, { c1: "done" });
    const hook = renderHook((f: FramingHook) => useVerticalMonitor(args(f)), { initialProps: done });
    await waitFor(() => expect(hook.result.current.target?.fallback).toBe(true));
    expect(hook.result.current.monitor!.followed).toBeNull();
    const samples = seen(() => 0.7);
    vi.mocked(api.peopleSamples).mockResolvedValue(samples);
    hook.rerender({ ...done, people: { c1: "running" } } as FramingHook);
    hook.rerender({ ...done, people: { c1: "done" } } as FramingHook);
    await waitFor(() => expect(hook.result.current.target?.fallback).toBe(false));
    expect(api.peopleSamples).toHaveBeenCalledTimes(3);
  });

  it("says when the recording has no proxy to look through", async () => {
    vi.mocked(api.peopleSamples).mockReset().mockRejectedValue(new ApiError(404, "no_people"));
    const f = { ...fakeFraming({ c1: { mode: "follow", x: 0.3 } }), noProxy: { c1: ["r1"] } } as FramingHook;
    const { hook } = mount({ kind: "set" }, f);
    expect(hook.result.current.target?.noProxy).toBe("GOPRO 1 has no preview yet, so the frame stays still.");
    await quiet();
  });

  it("sizes the window from the file at the playhead, as the export sizes each file", () => {
    const two = {
      ...project,
      cameras: [{ ...project.cameras[0], recordings: [{ ...project.cameras[0].recordings[0], media: [{ width: W, height: H, duration_s: 6 * 60 }, { width: 2704, height: 2028, duration_s: 4 * 60 }] }] }],
    } as unknown as Pick<Project, "cameras" | "sync">;
    const at = (t: number) =>
      renderHook(() =>
        useVerticalMonitor({ projectId: "p1", on: true, project: two, clip: { start: 100, end: 120 }, fps: 30, shot: shot(100, 1000), t, zoom: 1, clipShots: SHOTS, level: { kind: "set" }, framing: fakeFraming(), applyOps: vi.fn() }),
      ).result.current.monitor!.pic;
    expect(at(105)).toEqual(pictureSpan(W, H)); // the first file: 5.3K 16:9
    expect(at(500)).toEqual(pictureSpan(2704, 2028)); // the second: 2.7K 4:3
    expect(at(500)).not.toEqual(at(105));
  });

  it("a follow path is made again when the recording's sync moves", async () => {
    // the DJ is at 0.7 until 95 s of the recording, then at 0.3 (where the window starts)
    const samples = seen((i) => i < 95 * 4 ? 0.7 : 0.3);
    vi.mocked(api.peopleSamples).mockReset().mockResolvedValue(samples);
    const framing = fakeFraming({ c1: { mode: "follow", x: 0.3 } }, { c1: "done" });
    const args = (p: typeof project) => ({ projectId: "p1", on: true, project: p, clip: { start: 100, end: 120 }, fps: 30, shot: shotAt(108), t: 108, zoom: 1, clipShots: SHOTS, level: { kind: "set" } as const, framing, applyOps: vi.fn() });
    const hook = renderHook((p: typeof project) => useVerticalMonitor(args(p)), { initialProps: project });
    await waitFor(() => expect(hook.result.current.monitor?.followed).not.toBeNull());
    close(hook.result.current.monitor!.window.x, 0.3);
    const nudged = { ...project, sync: { r1: { offset_s: 0, drift_ppm: 0, nudge_s: 20 } } } as unknown as typeof project;
    hook.rerender(nudged); // the cut now shows recording 80–90 s, where the DJ is at 0.7
    const path = cutFollowPath({ shot: SHOTS[0], clip: { start: 100, end: 120 }, fps: 30, sync: nudged.sync.r1, people: samples, startX: 0.3, srcW: W, srcH: H });
    expect(pathX(path, 88)).toBeGreaterThan(0.3);
    close(hook.result.current.monitor!.window.x, pathX(path, 88));
  });

  it("Follow with people data draws the window along the path the export keys", async () => {
    const samples = seen((i) => i < 104 * 4 ? 0.3 : 0.7);
    vi.mocked(api.peopleSamples).mockResolvedValue(samples);
    const { hook } = mount({ kind: "set" }, fakeFraming({ c1: { mode: "follow", x: 0.3 } }, { c1: "done" }), 108);
    await waitFor(() => expect(hook.result.current.monitor?.followed).not.toBeNull());
    expect(hook.result.current.target?.fallback).toBe(false);
    const path = cutFollowPath({ shot: SHOTS[0], clip: { start: 100, end: 120 }, fps: 30, sync: project.sync.r1, people: samples, startX: 0.3, srcW: W, srcH: H });
    close(hook.result.current.monitor!.window.x, pathX(path, 108));
    expect(pathX(path, 108)).toBeGreaterThan(0.3); // on its way to the DJ at 0.7
    expect(hook.result.current.monitor!.followed).not.toBeNull();
  });

  it("a clip that shows the whole picture follows nobody, and a drag changes nothing", async () => {
    vi.mocked(api.peopleSamples).mockResolvedValue(seen(() => 0.7));
    const framing = { ...fakeFraming({ c1: { mode: "follow", x: 0.3 } }, { c1: "done" }), frame: [3840, 2160] } as unknown as FramingHook;
    const { hook } = mount({ kind: "set" }, framing, 108);
    await waitFor(() => expect(api.peopleSamples).toHaveBeenCalled());
    expect(hook.result.current.whole).toBe(true);
    expect(hook.result.current.monitor).toMatchObject({ followed: null, holding: false, window: { left: 0, width: 1 } });
    await act(async () => expect(await hook.result.current.setX(0.8)).toBe(false));
    expect(framing.set).not.toHaveBeenCalled();
  });

  it("a Follow drag draws the window at the dragged x, and follows again from there on release", async () => {
    const samples = seen(() => 0.7);
    vi.mocked(api.peopleSamples).mockResolvedValue(samples);
    const { hook } = mount({ kind: "set" }, fakeFraming({ c1: { mode: "follow", x: 0.3 } }, { c1: "done" }), 108);
    await waitFor(() => expect(hook.result.current.monitor?.followed).not.toBeNull());
    act(() => hook.result.current.preview(0.45));
    close(hook.result.current.monitor!.window.x, 0.45); // no path per pointer move
    expect(hook.result.current.monitor!.followed).toBeNull();
    close(hook.result.current.target!.framing.x, 0.45);
  });

  it("picking the DJ: everyone is offered, and the one clicked is the camera's for every clip, even at a cut", async () => {
    vi.mocked(api.peopleSamples).mockReset().mockResolvedValue(seen(() => 0.7));
    const framing = fakeFraming({ c1: { mode: "follow", x: 0.3, dj: [{ rec_id: "r1", t: 107, x: 0.2, y: 0.3 }, { rec_id: "r9", t: 108, x: 0.5, y: 0.5 }] } }, { c1: "done" });
    const { hook, applyOps } = mount({ kind: "cut", t: 100 }, framing, 108);
    expect(hook.result.current.target?.canPick).toBe(false); // nobody read yet
    await waitFor(() => expect(hook.result.current.target?.canPick).toBe(true));
    expect(hook.result.current.target?.picked).toBe(true);
    expect(hook.result.current.monitor!.people).toEqual([]);
    act(() => hook.result.current.setPicking(true));
    const [person] = hook.result.current.monitor!.people;
    expect(person.at).toEqual({ x: 0.7, y: 0.35 });
    close(person.left, 0.65);
    close(person.top, 0.3);
    await act(() => hook.result.current.pickDj(108, person.at));
    // the pick of the same moment goes, another recording's stays
    expect(framing.set).toHaveBeenLastCalledWith("c1", { dj: [{ rec_id: "r9", t: 108, x: 0.5, y: 0.5 }, { rec_id: "r1", t: 108, x: 0.7, y: 0.35 }] }, PICK_LABEL);
    expect(applyOps).not.toHaveBeenCalled();
    expect(hook.result.current.picking).toBe(false);
    await act(() => hook.result.current.unpickDj());
    expect(framing.set).toHaveBeenLastCalledWith("c1", { dj: [{ rec_id: "r9", t: 108, x: 0.5, y: 0.5 }] }, UNPICK_LABEL);
  });

  it("who is followed is read again once the engine has a pick", async () => {
    vi.mocked(api.peopleSamples).mockReset().mockResolvedValue(seen(() => 0.7));
    const args = (f: FramingHook) => ({ projectId: "p1", on: true, project, clip: { start: 100, end: 120 }, fps: 30, shot: shotAt(108), t: 108, zoom: 1, clipShots: SHOTS, level: { kind: "set" } as const, framing: f, applyOps: vi.fn() });
    const before = fakeFraming({ c1: { mode: "follow", x: 0.3 } }, { c1: "done" });
    const hook = renderHook((f: FramingHook) => useVerticalMonitor(args(f)), { initialProps: before });
    await waitFor(() => expect(hook.result.current.monitor?.followed).not.toBeNull());
    vi.mocked(api.peopleSamples).mockResolvedValue(seen(() => 0.4));
    const picked = { ...before, framing: { c1: { mode: "follow", x: 0.3, dj: [{ rec_id: "r1", t: 108, x: 0.4 }] } } };
    hook.rerender({ ...picked, saving: true } as FramingHook);
    expect(api.peopleSamples).toHaveBeenCalledTimes(1); // drawn, not saved yet
    hook.rerender({ ...picked, saving: false } as FramingHook);
    await waitFor(() => close(hook.result.current.monitor!.window.x, 0.4));
    expect(api.peopleSamples).toHaveBeenCalledTimes(2);
  });

  it("a point of the tile is a point of the picture, zoomed or not", () => {
    const pic = pictureSpan(W, H);
    const g = windowAt(0.1, 1.2, W, H);
    const p = tileToPicture(pictureToTile(0.3, g, 1.2, pic), downToTile(0.7, 1.2, 1), g, 1.2, pic, 1)!;
    close(p.x, 0.3);
    close(p.y, 0.7);
    expect(tileToPicture(0.02, 0.5, windowAt(0.5, 1, 4000, 3000), 1, pictureSpan(4000, 3000), 1)).toBeNull(); // beside a 4:3 picture
  });

  it("a refused or failed framing request is said, with the engine's words and Try again where it helps", async () => {
    const framing = fakeFraming();
    const applyOps = vi.fn().mockResolvedValue(true);
    const args = (f: FramingHook) => ({ projectId: "p1", on: true, project, clip: { start: 100, end: 120 }, fps: 30, shot: shotAt(105), t: 105, zoom: 1, clipShots: SHOTS, level: { kind: "set" } as const, framing: f, applyOps });
    const hook = renderHook((f: FramingHook) => useVerticalMonitor(args(f)), { initialProps: framing });
    expect(hook.result.current.problem).toBeNull();
    await act(() => hook.result.current.setX(0.3));
    hook.rerender({ ...framing, error: new ApiError(409, "refused", "", "That camera is gone.") } as FramingHook);
    expect(hook.result.current.problem).toMatchObject({ text: CHANGE_FAILED, detail: "That camera is gone.", retry: null });
    hook.rerender({ ...framing, error: new ApiError(0, "network", "offline") } as FramingHook);
    act(() => hook.result.current.problem!.retry!());
    expect(framing.set).toHaveBeenCalledTimes(2);
    expect(framing.set).toHaveBeenLastCalledWith("c1", { x: 0.3 });
    await act(() => hook.result.current.findPeople());
    hook.rerender({ ...framing, error: new ApiError(500, "job_failed", "queue full") } as FramingHook);
    expect(hook.result.current.problem).toMatchObject({ text: FIND_FAILED, detail: "queue full" });
    act(() => hook.result.current.problem!.retry!());
    expect(framing.findPeople).toHaveBeenCalledTimes(2);
  });
});
