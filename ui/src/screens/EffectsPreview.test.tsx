import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Shot, ShotEffect } from "../api/types";
import { FX_PREVIEW_KEY, ProgramFx, resetFxPreview, setFxPreview, useFxPreview, useProgramEffects, useProgramFx, type FxParts } from "../lib/useProgramEffects";
import type { ProgramState } from "../components/ProgramMonitor";

const ev = (over: Partial<ShotEffect> & Pick<ShotEffect, "kind" | "start" | "end">): ShotEffect => ({ amount: 0.5, scale_from: null, scale_to: null, decay_s: null, ...over });
const shot = (camera_id: string, start: number, end: number, effects: ShotEffect[]): Shot => ({
  start, end, camera_id, recording_id: "r", locked: false, part_id: null, cut: "beat", alive: 1, flags: [], effects,
});

function tile(): FxParts {
  return { box: document.createElement("div"), flash: document.createElement("div") };
}
const scaleOf = (el: HTMLElement) => parseFloat(el.style.transform.slice(6));

/** zoom in over the shot: 1 to 1.06 */
const zoomIn = (start: number, end: number) => ev({ kind: "motion", start, end, scale_from: 1, scale_to: 1.06 });
/** zoom out over the shot: 1.06 to 1 */
const zoomOut = (start: number, end: number) => ev({ kind: "motion", start, end, scale_from: 1.06, scale_to: 1 });
const flash = ev({ kind: "flash", start: 10, end: 10.5, amount: 1, decay_s: 0.5 });

function rig(shots: Record<string, Shot>) {
  const fx = new ProgramFx();
  const tiles = { c1: tile(), c2: tile() };
  fx.register("c1", tiles.c1);
  fx.register("c2", tiles.c2);
  const on = (cam: "c1" | "c2", enabled = true) => fx.setContext({ enabled, shot: shots[cam], cameraId: cam });
  return { fx, tiles, on };
}

describe("program effects", () => {
  it("a tick scales the on-air tile only, and Motion and Flash both apply", () => {
    const { fx, tiles, on } = rig({ c1: shot("c1", 10, 20, [zoomIn(10, 20), flash]), c2: shot("c2", 20, 30, [zoomOut(20, 30)]) });
    on("c1");
    fx.tick(10);
    expect(tiles.c1.box.style.transform).toBe("scale(1)");
    expect(tiles.c1.flash.style.opacity).toBe("0.9");
    fx.tick(15);
    expect(scaleOf(tiles.c1.box)).toBeCloseTo(1.03, 5);
    expect(tiles.c2.box.style.transform).not.toMatch(/1\.0/);
    fx.tick(20);
    expect(scaleOf(tiles.c1.box)).toBeCloseTo(1.06, 5);
    expect(tiles.c1.flash.style.opacity).toBe("0");
  });

  it("a tick 10 ms past a cut, with the context still on the old shot, holds that shot's end scale", () => {
    const { fx, tiles, on } = rig({ c1: shot("c1", 10, 20, [zoomIn(10, 20)]), c2: shot("c2", 20, 30, [zoomOut(20, 30)]) });
    on("c1");
    fx.tick(19.99);
    fx.tick(20.01);
    expect(scaleOf(tiles.c1.box)).toBeCloseTo(1.06, 5); // never snaps back to 1
    // the tile switch: the new shot starts where the old one ended
    fx.setContext({ enabled: true, shot: shot("c2", 20, 30, [zoomOut(20, 30)]), cameraId: "c2" });
    expect(tiles.c1.box.style.transform).toBe("scale(1)");
    expect(scaleOf(tiles.c2.box)).toBeCloseTo(1.06, 3);
  });

  it("a tile that registers after the clock stopped shows the effect at once", () => {
    const fx = new ProgramFx();
    fx.setContext({ enabled: true, shot: shot("c1", 10, 20, [zoomOut(10, 20)]), cameraId: "c1" });
    fx.tick(10);
    const t = tile();
    fx.register("c1", t);
    expect(t.box.style.transform).toBe("scale(1.06)");
  });

  it("a shot switch resets the old tile", () => {
    const { fx, tiles, on } = rig({ c1: shot("c1", 10, 11, [zoomIn(10, 11)]), c2: shot("c2", 11, 20, []) });
    on("c1");
    fx.tick(10.5);
    expect(tiles.c1.box.style.transform).not.toBe("scale(1)");
    fx.setContext({ enabled: true, shot: shot("c2", 11, 20, []), cameraId: "c2" });
    expect(tiles.c1.box.style.transform).toBe("scale(1)");
    expect(tiles.c1.flash.style.opacity).toBe("0");
    fx.tick(11);
    expect(tiles.c2.box.style.transform).toBe("scale(1)");
  });

  it("the picture is a function of time: seeking into the middle of a shot is right at once", () => {
    const { fx, tiles, on } = rig({ c1: shot("c1", 10, 20, [zoomIn(10, 20)]), c2: shot("c2", 20, 30, []) });
    on("c1");
    fx.tick(12.5); // p = 0.25
    expect(scaleOf(tiles.c1.box)).toBeCloseTo(1 + 0.06 * 0.15625, 5);
    fx.tick(10);
    expect(tiles.c1.box.style.transform).toBe("scale(1)");
  });

  it("with the switch off the transform is identity and the overlays are hidden (Cameras mode is the same)", () => {
    const { fx, tiles, on } = rig({ c1: shot("c1", 10, 20, [zoomIn(10, 20), flash]), c2: shot("c2", 20, 30, []) });
    on("c1");
    fx.tick(10);
    on("c1", false);
    expect(tiles.c1.box.style.transform).toBe("scale(1)");
    expect(tiles.c1.flash.style.opacity).toBe("0");
    fx.tick(15);
    expect(tiles.c1.box.style.transform).toBe("scale(1)");
    fx.setContext({ enabled: true, shot: null, cameraId: null }); // a slate: no effects
    fx.tick(15);
    expect(tiles.c1.box.style.transform).toBe("scale(1)");
  });

  it("a tick never re-renders the screen that owns the monitor", () => {
    let renders = 0;
    const program: ProgramState = { shot: shot("c1", 10, 20, [zoomIn(10, 20)]), cameraId: "c1", slate: null, caption: null };
    let fxRef: ProgramFx | null = null;
    function Host() {
      renders++;
      const fx = useProgramFx();
      fxRef = fx;
      useProgramEffects(fx, true, program);
      return null;
    }
    render(<Host />);
    const base = renders;
    act(() => {
      for (let i = 0; i < 100; i++) fxRef!.tick(10 + i * 0.01);
    });
    expect(renders).toBe(base);
  });
});

describe("Effects in preview switch", () => {
  const mm = (matches: boolean) => vi.stubGlobal("matchMedia", (q: string) => ({ matches: matches && q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {} }));
  beforeEach(() => {
    localStorage.clear();
    resetFxPreview();
  });
  afterEach(() => vi.unstubAllGlobals());
  function Probe() {
    const p = useFxPreview();
    return <button data-on={String(p.on)} data-reason={p.reason ?? ""} onClick={p.toggle} />;
  }

  it("is on by default", () => {
    mm(false);
    const { container } = render(<Probe />);
    expect(container.querySelector("button")!.dataset.on).toBe("true");
  });

  it("defaults off under reduced motion, naming the reason, and a choice to turn it on is remembered", () => {
    mm(true);
    const { container } = render(<Probe />);
    const b = () => container.querySelector("button")!;
    expect(b().dataset.on).toBe("false");
    expect(b().dataset.reason).toBe("reduced-motion");
    act(() => b().click());
    expect(b().dataset.on).toBe("true");
    expect(localStorage.getItem(FX_PREVIEW_KEY)).toBe("on");
  });

  it("persists: a stored off is read back, and the user's own choice has the reason user", () => {
    mm(false);
    setFxPreview(false);
    expect(localStorage.getItem(FX_PREVIEW_KEY)).toBe("off");
    const { container } = render(<Probe />);
    expect(container.querySelector("button")!.dataset.on).toBe("false");
    expect(container.querySelector("button")!.dataset.reason).toBe("user");
  });

  it("survives a localStorage that throws", () => {
    mm(false);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const { container } = render(<Probe />);
    expect(container.querySelector("button")!.dataset.on).toBe("true");
    act(() => container.querySelector("button")!.click());
    expect(container.querySelector("button")!.dataset.on).toBe("false");
    vi.restoreAllMocks();
  });
});
