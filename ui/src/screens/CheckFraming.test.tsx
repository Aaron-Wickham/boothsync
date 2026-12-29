/** Check framing: each camera at a moment of every song, its window moved, and taken back. */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Framing, FramingCheck, PeopleState } from "../api/types";

vi.mock("../lib/engine", () => ({ useEngineEvents: () => {}, useEngineLost: () => false }));
vi.mock("../api/client", async (orig) => {
  const real = await orig<typeof import("../api/client")>();
  return { ...real, videoApi: { framing: vi.fn(), frameUrl: vi.fn(), frameWhy: vi.fn() }, api: { ...real.api, getFraming: vi.fn(), patchFraming: vi.fn(), findPeople: vi.fn() } };
});

import { api, videoApi } from "../api/client";
import { CheckFraming } from "../components/CheckFraming";
import { SettingStepsContext, type Landed } from "../lib/settingSteps";

const v = vi.mocked(videoApi);
const a = vi.mocked(api);
const HALF = 0.158;
let framing: Record<string, Framing>;
let people: Record<string, PeopleState>;
const onClose = vi.fn();

const check = (): FramingCheck => ({
  width: 1215,
  height: 2160,
  cameras: ["wide", "side"].map((id) => ({
    id,
    label: id === "wide" ? "Wide" : "Side",
    framing: framing[id],
    people: people[id],
    moments: ["First song", "Second song"].map((song, i) => ({ t: 30 + i * 60, song, rec_id: `r-${id}`, src_w: 3840, src_h: 2160, x: framing[id].x, half: HALF, own: false })),
  })),
});

beforeEach(() => {
  vi.resetAllMocks();
  framing = { wide: { mode: "fixed", x: 0.5 }, side: { mode: "fixed", x: 0.4 } };
  people = { wide: "none", side: "done" };
  v.framing.mockImplementation(async () => check());
  v.frameUrl.mockImplementation((_p, q) => `/frame?${JSON.stringify(q)}`);
  a.getFraming.mockImplementation(async () => ({ framing, people }));
  a.findPeople.mockResolvedValue({ jobs: [], no_proxy: [] });
  a.patchFraming.mockImplementation(async (_p, patch) => {
    for (const [id, part] of Object.entries(patch)) framing = { ...framing, [id]: { ...framing[id], ...part } };
    return { framing, people };
  });
});
/** the picture on its way: the window lies over it, so it comes with it */
const coming = () => waitFor(() => document.querySelector<HTMLImageElement>(".all-stage img[hidden]") ?? Promise.reject(new Error("no frame")));
const mount = async () => {
  render(<CheckFraming projectId="p1" onClose={onClose} />);
  fireEvent.load(await coming());
  return screen.findByRole("slider", { name: "What shows of Wide" });
};

describe("Check framing", () => {
  it("shows all the camera filmed, with the part that is saved lit", async () => {
    const window = await mount();
    const img = screen.getByRole("img", { name: "Wide at 0:30" });
    expect(JSON.parse(img.getAttribute("src")!.slice(7))).toMatchObject({ which: "set", t: 30, whole: true });
    expect(window.querySelector<HTMLElement>(".vw-window")!.style.width).toBe("31.6%");
    expect(screen.getByText("Your clips use this framing too.")).toBeInTheDocument();
  });

  it("moves with the arrow keys and a drag, kept inside the picture, and ⌘Z takes it back", async () => {
    const window = await mount();
    fireEvent.keyDown(window, { key: "ArrowRight" });
    await waitFor(() => expect(a.patchFraming).toHaveBeenLastCalledWith("p1", { wide: { x: 0.51 } }));
    window.getBoundingClientRect = () => ({ width: 1000 }) as DOMRect;
    fireEvent.pointerDown(window, { button: 0, clientX: 500 });
    fireEvent.pointerMove(window, { clientX: 1400 });
    fireEvent.blur(globalThis.window); // another app in front: it goes back, and the release moves nothing
    fireEvent.pointerUp(window);
    fireEvent.pointerDown(window, { button: 0, clientX: 500 });
    fireEvent.pointerMove(window, { clientX: 1400 });
    expect(a.patchFraming).toHaveBeenCalledTimes(1);
    fireEvent.pointerUp(window);
    await waitFor(() => expect(a.patchFraming).toHaveBeenLastCalledWith("p1", { wide: { x: 0.842 } }));
    await waitFor(() => expect(framing.wide.x).toBe(0.842));
    fireEvent.keyDown(document.body, { code: "KeyZ", key: "z", metaKey: true });
    await waitFor(() => expect(framing.wide.x).toBe(0.51));
  });

  it("goes back when the engine's place for the moment is another, or the change wasn't taken", async () => {
    const window = await mount();
    const place = () => screen.getByRole("slider", { name: "What shows of Wide" }).getAttribute("aria-valuenow");
    const stays = check();
    v.framing.mockImplementation(async () => structuredClone(stays));
    fireEvent.keyDown(window, { key: "ArrowRight", shiftKey: true });
    expect(place()).toBe("55");
    await waitFor(() => expect(place()).toBe("50"));
    a.patchFraming.mockRejectedValue(new Error("offline"));
    fireEvent.keyDown(window, { key: "ArrowRight", shiftKey: true });
    expect(place()).toBe("55");
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    await waitFor(() => expect(place()).toBe("50"));
  });

  it("steps through the songs, and stays on the song when the camera changes", async () => {
    await mount();
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("2 of 2")).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Camera" })).getByRole("radio", { name: "Side" }));
    fireEvent.load(await coming());
    expect(screen.getByRole("slider", { name: "What shows of Side" })).toBeInTheDocument();
    expect(within(screen.getByRole("radiogroup", { name: "Song" })).getByRole("radio", { name: "Second song" })).toBeChecked();
  });

  it("follows the DJ, and offers to find people where nobody was looked for", async () => {
    await mount();
    fireEvent.click(screen.getByRole("radio", { name: "Follow the DJ" }));
    fireEvent.click(await screen.findByRole("button", { name: "Find people" }));
    await waitFor(() => expect(a.findPeople).toHaveBeenCalledWith("p1", "wide"));
    framing = { ...framing, side: { mode: "follow", x: 0.4 } };
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Camera" })).getByRole("radio", { name: "Side" }));
    fireEvent.click(screen.getByRole("radio", { name: "Follow the DJ" }));
    expect(await screen.findByTitle("The window follows the DJ.")).toBeInTheDocument();
  });

  it("what was changed here is one step of the screen's own undo once it is closed", async () => {
    const landed: Landed[] = [];
    const change = vi.fn(async (_label: string, run: () => Promise<Landed | null>) => {
      const got = await run();
      if (got) landed.push(got);
      return !!got;
    });
    const shown = render(
      <SettingStepsContext.Provider value={{ save: vi.fn(), change }}>
        <CheckFraming projectId="p1" onClose={onClose} />
      </SettingStepsContext.Provider>,
    );
    fireEvent.load(await coming());
    const window = await screen.findByRole("slider", { name: "What shows of Wide" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    await waitFor(() => expect(framing.wide.x).toBeCloseTo(0.51));
    fireEvent.keyDown(window, { key: "ArrowRight" });
    await waitFor(() => expect(framing.wide.x).toBeCloseTo(0.52));
    await waitFor(() => expect(a.getFraming).toHaveBeenCalled());
    expect(change).not.toHaveBeenCalled();
    shown.unmount();
    await waitFor(() => expect(landed).toHaveLength(1));
    await landed[0].undo();
    expect(framing).toEqual({ wide: { mode: "fixed", x: 0.5 }, side: { mode: "fixed", x: 0.4 } });
    await landed[0].redo();
    expect(framing.wide.x).toBeCloseTo(0.52);
  });

  it("nothing changed is no step", async () => {
    const change = vi.fn();
    const shown = render(
      <SettingStepsContext.Provider value={{ save: vi.fn(), change }}>
        <CheckFraming projectId="p1" onClose={onClose} />
      </SettingStepsContext.Provider>,
    );
    fireEvent.load(await coming());
    shown.unmount();
    expect(change).not.toHaveBeenCalled();
  });
});
