import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as client from "../../api/client";
import { ApiError } from "../../api/client";
import type { EditSettings, LookSettings, Project, SavedLook, Shot } from "../../api/types";
import { proxyTime } from "../../lib/clipPreview";
import { neededParts } from "../../lib/lookFootage";
import { lookPreview } from "../../lib/lookPreview";
import { LOOKS, lookOf, lookPattern, lookSettings, previewSpan } from "../../lib/looks";
import { PlayheadStore } from "../../lib/playhead";
import type { EditActions } from "../../lib/useEditActions";
import { resetLooks } from "../../lib/useLooks";
import { LookPreview } from "./LookPreview";
import { holdTimers, pass, quiet } from "../../test/quiet";
import { LOOK_HOVER_MS, Looks } from "./Looks";

const base: EditSettings = { energy: 1, plan: "club", ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] };
const actions = () => ({ setCutFeature: vi.fn(), say: vi.fn() }) as unknown as EditActions & { setCutFeature: ReturnType<typeof vi.fn>; say: ReturnType<typeof vi.fn> };
const NIGHT: SavedLook = { id: "user-1", name: "Late night", builtin: false, settings: { ...LOOKS[1].settings, plan: "even", strobe: true } };
const builtins = (): SavedLook[] => LOOKS.map(({ line: _line, ...l }) => l);

const project = {
  id: "p1",
  cameras: [{ id: "c1", recordings: [{ id: "r1", proxy_path: "/x.mp4", media: [] }] }],
  sync: { r1: { offset_s: 0, drift_ppm: 0, nudge_s: 0, status: "ok" } },
  settings: {},
} as unknown as Project;
const SHOTS = [{ start: 0, end: 300, camera_id: "c1", recording_id: "r1", effects: [], flags: [] }] as unknown as Shot[];

/** the engine's answers: `own` is what it keeps */
function engine(own: SavedLook[] = []) {
  return {
    get: vi.spyOn(client, "getLooks").mockImplementation(async () => ({ looks: [...builtins(), ...own] })),
    part: vi.spyOn(client, "proxyPart").mockImplementation(async (_id, rec, start) => ({ src: `/part/${rec}`, start })),
    preview: vi.spyOn(client, "previewLook").mockImplementation(async (_id, start, end) => ({ start, end, shots: SHOTS })),
  };
}
const stage = (over: Partial<React.ComponentProps<typeof LookPreview>> = {}) => {
  const playhead = new PlayheadStore(100);
  return <LookPreview project={project} shots={SHOTS} drops={[{ t: 40 }, { t: 120 }, { t: 260 }]} playhead={playhead} end={300} playing={false} onPause={() => {}} music motion {...over} />;
};
const tile = (name: RegExp) => screen.getByRole("radio", { name });
const box = (name: RegExp) => tile(name).parentElement!;
/** a mouse arriving on a tile and resting there */
const hover = async (name: RegExp) => {
  holdTimers();
  fireEvent.pointerEnter(box(name), { pointerType: "mouse" });
  await pass(LOOK_HOVER_MS);
  vi.useRealTimers();
};

beforeEach(() => {
  resetLooks();
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
});
afterEach(() => {
  act(() => lookPreview.stop());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("which Look the settings are", () => {
  it("every look is told apart by what it sets, and its own settings read back as that look", () => {
    for (const l of LOOKS) expect(lookOf({ ...base, ...l.settings }, LOOKS)?.id).toBe(l.id);
    expect(new Set(LOOKS.map((l) => JSON.stringify(l.settings))).size).toBe(LOOKS.length);
  });

  it("the defaults are Club; a hand change is nobody's look; the mix and section types don't count", () => {
    expect(lookOf(base, LOOKS)?.id).toBe("club");
    expect(lookOf({ ...base, plan: "even" }, LOOKS)).toBeNull();
    expect(lookOf({ ...base, role_rules: false }, LOOKS)).toBeNull();
    expect(lookOf({ ...base, ratios: { c1: 80 }, kind_overrides: { drop: { rate: 2 } } }, LOOKS)?.id).toBe("club");
    expect(lookOf({ ...base, ...NIGHT.settings }, [...LOOKS, NIGHT])?.id).toBe("user-1");
  });
});

describe("a Look's picture", () => {
  const all: LookSettings[] = ([0.5, 1, 2] as const).flatMap((energy) =>
    (["club", "crowd", "dj", "even"] as const).flatMap((plan) =>
      [true, false].flatMap((strobe) => [true, false].flatMap((hero_drops) => [true, false].map((pace_from_energy) => ({ energy, plan, strobe, hero_drops, pace_from_energy, role_rules: true })))),
    ),
  );
  it("is 64 beats of cuts whatever the settings, and a camera never follows itself", () => {
    for (const s of all) {
      const p = lookPattern(s);
      expect(p.reduce((n, x) => n + x.beats, 0)).toBe(64);
      expect(p.every((x) => x.beats >= 1)).toBe(true);
      for (let i = 1; i < p.length; i++) expect(p[i].cam, JSON.stringify(s)).not.toBe(p[i - 1].cam);
    }
  });
  it("draws what is set: faster is more cuts, strobe flips before the drop", () => {
    const n = (o: Partial<LookSettings>) => lookPattern({ ...LOOKS[1].settings, ...o }).length;
    expect(n({ energy: 0.5 })).toBeLessThan(n({}));
    expect(n({ energy: 2 })).toBeGreaterThan(n({}));
    expect(lookPattern(LOOKS[2].settings).filter((x) => x.beats === 1).length).toBeGreaterThanOrEqual(4);
  });
});

describe("previewSpan", () => {
  it("is 8 seconds around the nearest drop, else the playhead, inside the set", () => {
    expect(previewSpan([{ t: 40 }, { t: 120 }], 100, 300)).toEqual({ start: 116, end: 124 });
    expect(previewSpan([], 100, 300)).toEqual({ start: 96, end: 104 });
    expect(previewSpan([{ t: 1 }], 0, 300)).toEqual({ start: 0, end: 8 });
    expect(previewSpan([], 299, 300)).toEqual({ start: 292, end: 300 });
    expect(previewSpan([], 2, 5)).toEqual({ start: 0, end: 5 });
  });
});

describe("neededParts", () => {
  it("is one stretch per recording in its own time, a held frame's moment included", () => {
    const p = { cameras: project.cameras, sync: { r1: { ...project.sync.r1, offset_s: 10 } } } as unknown as Project;
    const cut = (start: number, end: number, hold?: number) => ({ start, end, recording_id: "r1", hold }) as unknown as Shot;
    const at = (t: number) => proxyTime(p, cut(0, 1), t);
    expect(neededParts(p, [cut(90, 102), cut(104, 105)], { start: 100, end: 108 }).r1).toEqual({ start: at(100) - 0.5, end: at(105) + 0.5 });
    expect(neededParts(p, [cut(100, 102, 70)], { start: 100, end: 108 }).r1).toEqual({ start: 69.5, end: 70.5 });
  });
});

describe("Looks", () => {
  it("the lit tile is the current look; picking another sets it in one step with its name for undo", async () => {
    engine();
    const a = actions();
    render(<Looks settings={base} actions={a} disabled={false} />);
    expect(tile(/^Club/)).toHaveAttribute("aria-checked", "true");
    fireEvent.click(tile(/^Hype/));
    expect(a.setCutFeature).toHaveBeenCalledWith({ energy: 2, plan: "crowd", strobe: true, hero_drops: true, pace_from_energy: true, role_rules: true }, "Look: Hype.", "Change look to Hype");
    fireEvent.click(tile(/^Club/)); // already on: nothing to do
    expect(a.setCutFeature).toHaveBeenCalledTimes(1);
    await quiet();
  });

  it("settings changed by hand light no tile and say Custom; arrow keys still pick", async () => {
    engine();
    const a = actions();
    render(<Looks settings={{ ...base, plan: "even" }} actions={a} disabled={false} />);
    expect(screen.getByText("Custom")).toBeInTheDocument();
    expect(screen.queryByRole("radio", { checked: true })).toBeNull();
    fireEvent.keyDown(screen.getAllByRole("radio")[1], { key: "ArrowLeft" });
    expect(a.setCutFeature).toHaveBeenCalledWith(expect.objectContaining({ energy: 0.5 }), "Look: Smooth.", "Change look to Smooth");
    await quiet();
  });

  it("disabled: nothing is sent", async () => {
    engine();
    const a = actions();
    render(<Looks settings={base} actions={a} disabled />);
    fireEvent.click(tile(/^Hype/));
    expect(a.setCutFeature).not.toHaveBeenCalled();
    await quiet();
  });

  it("custom settings are saved under a name, exactly as they are, and the new tile is lit", async () => {
    engine();
    const save = vi.spyOn(client, "saveLook").mockImplementation(async (name, settings) => ({ id: "user-9", name, builtin: false, settings }));
    const a = actions();
    const s = { ...base, ...NIGHT.settings, ratios: { c1: 70 } };
    render(<Looks settings={s} actions={a} disabled={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Save as my Look" }));
    const field = screen.getByLabelText("Look name");
    expect(field).toHaveAttribute("maxlength", "40");
    fireEvent.change(field, { target: { value: "  Peak   time " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(tile(/^Peak time/)).toHaveAttribute("aria-checked", "true"));
    expect(save).toHaveBeenCalledWith("Peak time", lookSettings(s)); // no camera mix in it
    expect(screen.queryByText("Custom")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save as my Look" })).toBeNull();
    expect(a.say).toHaveBeenCalledWith("Saved as Peak time.");
    expect(a.setCutFeature).not.toHaveBeenCalled(); // saving changes nothing in the edit
  });

  it("a refused name keeps what was typed and says why; Esc gives up", async () => {
    engine();
    vi.spyOn(client, "saveLook").mockRejectedValue(new ApiError(400, "invalid_name", "Hype is one of the app's own Looks. Pick another name."));
    render(<Looks settings={{ ...base, plan: "even" }} actions={actions()} disabled={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Save as my Look" }));
    fireEvent.change(screen.getByLabelText("Look name"), { target: { value: "Hype" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("one of the app's own Looks");
    expect(screen.getByLabelText("Look name")).toHaveValue("Hype");
    fireEvent.keyDown(screen.getByLabelText("Look name"), { key: "Escape" });
    expect(screen.queryByLabelText("Look name")).toBeNull();
  });

  it("one of the user's own is applied like the app's, renamed, and deleted once confirmed", async () => {
    engine([NIGHT]);
    const rename = vi.spyOn(client, "renameLook").mockImplementation(async (_id, name) => ({ ...NIGHT, name }));
    const remove = vi.spyOn(client, "deleteLook").mockResolvedValue({ ok: true });
    const a = actions();
    render(<Looks settings={base} actions={a} disabled={false} />);
    fireEvent.click(await screen.findByRole("radio", { name: /^Late night/ }));
    expect(a.setCutFeature).toHaveBeenCalledWith(NIGHT.settings, "Look: Late night.", "Change look to Late night");
    const menu = (item: string) => {
      fireEvent.click(screen.getByRole("button", { name: /^Actions for/ }));
      fireEvent.click(screen.getByRole("menuitem", { name: item }));
    };
    menu("Rename");
    expect(screen.getByLabelText("Look name")).toHaveValue("Late night");
    fireEvent.change(screen.getByLabelText("Look name"), { target: { value: "Closing" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("radio", { name: /^Closing/ })).toBeInTheDocument();
    expect(rename).toHaveBeenCalledWith("user-1", "Closing");
    menu("Delete");
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(remove).not.toHaveBeenCalled();
    menu("Delete");
    const ask = screen.getByRole("group", { name: "Before this is deleted" });
    expect(ask).toHaveTextContent("Delete Closing?");
    fireEvent.click(within(ask).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByRole("radio", { name: /^Closing/ })).toBeNull());
    expect(remove).toHaveBeenCalledWith("user-1");
    expect(a.setCutFeature).toHaveBeenCalledTimes(1);
  });

  it("the user's own looks that can't be read say so, with Try again", async () => {
    vi.spyOn(client, "getLooks").mockRejectedValueOnce(new ApiError(500, "internal", "boom")).mockResolvedValue({ looks: [] });
    render(<Looks settings={{ ...base, plan: "even" }} actions={actions()} disabled={false} />);
    expect(await screen.findByText("Couldn't load your own looks.")).toBeInTheDocument();
    expect(screen.getAllByRole("radio")).toHaveLength(4);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByText("Couldn't load your own looks.")).toBeNull());
  });

  it("an older engine: the four Looks work, with nothing to save or preview", async () => {
    vi.spyOn(client, "getLooks").mockRejectedValue(new ApiError(404, "not_found", ""));
    const preview = vi.spyOn(client, "previewLook");
    render(
      <>
        <Looks settings={{ ...base, plan: "even" }} actions={actions()} disabled={false} />
        {stage()}
      </>,
    );
    await hover(/^Hype/);
    expect(screen.getAllByRole("radio")).toHaveLength(4);
    expect(screen.queryByRole("button")).toBeNull();
    expect(preview).not.toHaveBeenCalled();
  });
});

describe("previewing a Look", () => {
  const show = async (a = actions(), over: Partial<React.ComponentProps<typeof LookPreview>> = {}, settings = base) => {
    const e = engine([NIGHT]);
    const ui = (o = over) => (
      <>
        <Looks settings={settings} actions={a} disabled={false} />
        {stage(o)}
      </>
    );
    const r = render(ui());
    await screen.findByRole("radio", { name: /^Late night/ });
    return { ...e, a, again: (o: typeof over) => r.rerender(ui({ ...over, ...o })) };
  };

  it("the pointer resting on a tile plays that Look around the nearest drop, silently; leaving ends it at once", async () => {
    const { preview, part, a } = await show();
    await hover(/^Hype/);
    expect(preview).toHaveBeenCalledWith("p1", 116, 124, LOOKS[2].settings);
    // only the seconds that play: the page's own players leave no connection to stream over
    expect(part).toHaveBeenCalledWith("p1", "r1", 115.5, 124.5);
    expect(await screen.findByText("Previewing Hype")).toBeInTheDocument();
    expect(tile(/^Hype/)).toHaveClass("trying");
    expect(document.querySelector("audio")).toBeNull();
    fireEvent.pointerLeave(box(/^Hype/), { pointerType: "mouse" });
    expect(screen.queryByTestId("look-preview")).toBeNull();
    expect(tile(/^Hype/)).not.toHaveClass("trying");
    expect(a.setCutFeature).not.toHaveBeenCalled(); // never the edit, never undo
  });

  it("crossing a tile, or resting on the lit one, plays nothing", async () => {
    const { preview } = await show();
    fireEvent.pointerEnter(box(/^Hype/), { pointerType: "mouse" });
    fireEvent.pointerLeave(box(/^Hype/), { pointerType: "mouse" });
    await hover(/^Club/);
    expect(preview).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Preview Club" })).toBeNull();
  });

  it("the play button plays it with the music and pauses the set; pressing again stops", async () => {
    const onPause = vi.fn();
    const { preview } = await show(actions(), { onPause });
    fireEvent.click(screen.getByRole("button", { name: "Preview Late night" }));
    expect(onPause).toHaveBeenCalled();
    expect(await screen.findByText("Previewing Late night")).toBeInTheDocument();
    expect(preview).toHaveBeenCalledWith("p1", 116, 124, NIGHT.settings);
    expect(document.querySelector("audio")).toHaveAttribute("src", client.api.audioUrl("p1", "master", 116, 124));
    fireEvent.click(screen.getByRole("button", { name: "Stop previewing Late night" }));
    expect(screen.queryByTestId("look-preview")).toBeNull();
  });

  it("choosing the tile mid-preview ends the preview, then applies it once", async () => {
    const a = actions();
    const { a: acts } = await show(a);
    await hover(/^Hype/);
    await screen.findByText("Previewing Hype");
    fireEvent.click(tile(/^Hype/));
    expect(acts.setCutFeature).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("look-preview")).toBeNull();
    expect(acts.setCutFeature).toHaveBeenCalledWith(LOOKS[2].settings, "Look: Hype.", "Change look to Hype");
  });

  it("an answer that comes after the pointer left is dropped", async () => {
    let answer: (v: { start: number; end: number; shots: Shot[] }) => void = () => {};
    const { preview } = await show();
    preview.mockImplementation(() => new Promise((r) => (answer = r)));
    await hover(/^Hype/);
    fireEvent.pointerLeave(box(/^Hype/), { pointerType: "mouse" });
    await act(async () => answer({ start: 116, end: 124, shots: SHOTS }));
    expect(screen.queryByTestId("look-preview")).toBeNull();
  });

  it("Esc, the set starting to play, and the cuts changing each give the picture back", async () => {
    const { again } = await show();
    const start = async () => {
      fireEvent.click(screen.getByRole("button", { name: "Preview Hype" }));
      await screen.findByText("Previewing Hype");
    };
    await start();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("look-preview")).toBeNull();
    await start();
    again({ playing: true });
    expect(screen.queryByTestId("look-preview")).toBeNull();
    again({ playing: false });
    await start();
    again({ shots: [...SHOTS] });
    expect(screen.queryByTestId("look-preview")).toBeNull();
  });

  it("while the set plays the pointer starts nothing", async () => {
    const { preview } = await show(actions(), { playing: true });
    await hover(/^Hype/);
    expect(preview).not.toHaveBeenCalled();
  });

  it("Reduce Motion: only the play button plays", async () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduce"), addEventListener: () => {}, removeEventListener: () => {} }));
    const { preview } = await show();
    await hover(/^Hype/);
    expect(preview).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Preview Hype" }));
    expect(await screen.findByText("Previewing Hype")).toBeInTheDocument();
  });

  it("a preview that can't be had says so when it was asked for, and not for a passing pointer", async () => {
    const { preview } = await show();
    preview.mockRejectedValue(new ApiError(0, "network", ""));
    await hover(/^Hype/);
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Preview Hype" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't preview Hype. Try again.");
  });

  it("no picture on screen: no preview is offered", async () => {
    engine();
    render(<Looks settings={{ ...base, plan: "even" }} actions={actions()} disabled={false} />);
    await screen.findByRole("button", { name: "Save as my Look" });
    expect(screen.queryByRole("button", { name: /^Preview/ })).toBeNull();
  });
});
