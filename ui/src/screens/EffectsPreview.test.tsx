import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Shot, ShotEffect } from "../api/types";
import { FX_PREVIEW_KEY, ProgramFx, resetFxPreview, setFxPreview, useFxPreview, useProgramEffects, useProgramFx, type FxParts } from "../lib/useProgramEffects";
import type { ProgramState } from "../components/ProgramMonitor";

const ev = (over: Partial<ShotEffect> & Pick<ShotEffect, "kind" | "start" | "end">): ShotEffect => ({ amount: 0.5, ramp: null, slice_s: null, decay_s: null, ...over });
const shot = (camera_id: string, start: number, end: number, effects: ShotEffect[]): Shot => ({
  start, end, camera_id, recording_id: "r", locked: false, part_id: null, cut: "beat", alive: 1, flags: [], effects,
});

interface Tile extends FxParts {
  video: HTMLVideoElement & { requestVideoFrameCallback: ReturnType<typeof vi.fn> };
  ctx: { drawImage: ReturnType<typeof vi.fn>; clearRect: ReturnType<typeof vi.fn> };
}
function tile(): Tile {
  const box = document.createElement("div");
  const video = document.createElement("video") as Tile["video"];
  video.requestVideoFrameCallback = vi.fn(() => 1);
  (video as unknown as { cancelVideoFrameCallback: () => void }).cancelVideoFrameCallback = vi.fn();
  box.appendChild(video);
  const flash = document.createElement("div");
  const canvas = document.createElement("canvas");
  const ctx = { drawImage: vi.fn(), clearRect: vi.fn() };
  canvas.getContext = (() => ctx) as unknown as HTMLCanvasElement["getContext"];
  return { box, flash, canvas, video, ctx };
}

const punch = ev({ kind: "punch_in", start: 10, end: 12, decay_s: 2 });
const flash = ev({ kind: "flash", start: 10, end: 10.5, amount: 1, decay_s: 0.5 });
const stutter = ev({ kind: "stutter", start: 20, end: 20.5, slice_s: 0.125 });

function rig(shots: Record<string, Shot>) {
  const fx = new ProgramFx();
  const tiles = { c1: tile(), c2: tile() };
  fx.register("c1", tiles.c1);
  fx.register("c2", tiles.c2);
  const on = (cam: "c1" | "c2", enabled = true) => fx.setContext({ enabled, shot: shots[cam], cameraId: cam });
  return { fx, tiles, on };
}

describe("program effects", () => {
  it("a tick at the drop scales the on-air tile only", () => {
    const { fx, tiles, on } = rig({ c1: shot("c1", 10, 20, [punch, flash]), c2: shot("c2", 20, 30, []) });
    on("c1");
    fx.tick(10, true);
    expect(tiles.c1.box.style.transform).toBe("scale(1.125)");
    expect(tiles.c1.flash.style.opacity).toBe("0.9");
    expect(tiles.c2.box.style.transform).not.toMatch(/1\.1/);
    fx.tick(12, true); // past the event: back to rest
    expect(tiles.c1.box.style.transform).toBe("scale(1)");
    expect(tiles.c1.flash.style.opacity).toBe("0");
  });

  it("a tile that registers after the clock stopped shows the effect at once", () => {
    const fx = new ProgramFx();
    fx.setContext({ enabled: true, shot: shot("c1", 10, 20, [punch]), cameraId: "c1" });
    fx.tick(10, false);
    const t = tile();
    fx.register("c1", t);
    expect(t.box.style.transform).toBe("scale(1.125)");
  });

  it("a shot switch mid-punch resets the old tile", () => {
    const { fx, tiles, on } = rig({ c1: shot("c1", 10, 11, [{ ...punch, end: 11 }]), c2: shot("c2", 11, 20, []) });
    on("c1");
    fx.tick(10.5, true);
    expect(tiles.c1.box.style.transform).not.toBe("scale(1)");
    fx.setContext({ enabled: true, shot: shot("c2", 11, 20, []), cameraId: "c2" });
    expect(tiles.c1.box.style.transform).toBe("scale(1)");
    expect(tiles.c1.flash.style.opacity).toBe("0");
    fx.tick(11, true);
    expect(tiles.c2.box.style.transform).toBe("scale(1)");
  });

  it("the picture is a function of time: seeking into the middle of a punch-in is right at once", () => {
    const { fx, tiles, on } = rig({ c1: shot("c1", 10, 20, [punch]), c2: shot("c2", 20, 30, []) });
    on("c1");
    fx.tick(11, false);
    const mid = 1 + 0.25 * 0.5 * (1 - 0.5) ** 3;
    expect(parseFloat(tiles.c1.box.style.transform.slice(6))).toBeCloseTo(mid, 4);
    fx.tick(15, false); // scrubbed out of it: no stuck zoom
    expect(tiles.c1.box.style.transform).toBe("scale(1)");
  });

  describe("stutter", () => {
    const bitmaps: { close: ReturnType<typeof vi.fn> }[] = [];
    beforeEach(() => {
      bitmaps.length = 0;
      vi.stubGlobal(
        "createImageBitmap",
        vi.fn(async () => {
          const b = { close: vi.fn(), width: 640, height: 360 };
          bitmaps.push(b);
          return b;
        }),
      );
    });
    afterEach(() => vi.unstubAllGlobals());
    const flush = () => act(() => Promise.resolve());

    it("seeking into one draws nothing and passes the picture through", () => {
      const { fx, tiles, on } = rig({ c1: shot("c1", 15, 25, [stutter]), c2: shot("c2", 25, 30, []) });
      on("c1");
      fx.tick(5, false);
      fx.tick(20.3, false); // a seek, paused
      fx.tick(20.4, true); // playing on from there: the event was not entered by playing
      fx.tick(20.45, true);
      expect(tiles.c1.video.requestVideoFrameCallback).not.toHaveBeenCalled();
      expect(tiles.c1.ctx.drawImage).not.toHaveBeenCalled();
      expect(tiles.c1.canvas.style.visibility).not.toBe("visible");
    });

    it("a large jump while playing is a seek too", () => {
      const { fx, tiles, on } = rig({ c1: shot("c1", 15, 25, [stutter]), c2: shot("c2", 25, 30, []) });
      on("c1");
      fx.tick(5, true);
      fx.tick(20.01, true);
      expect(tiles.c1.video.requestVideoFrameCallback).not.toHaveBeenCalled();
    });

    it("playing into one captures the slice, loops it, and leaving clears the canvas", async () => {
      const { fx, tiles, on } = rig({ c1: shot("c1", 15, 25, [stutter]), c2: shot("c2", 25, 30, []) });
      on("c1");
      fx.tick(19.99, true);
      fx.tick(20.0, true);
      expect(tiles.c1.video.requestVideoFrameCallback).toHaveBeenCalledTimes(1);
      const cb = tiles.c1.video.requestVideoFrameCallback.mock.calls[0][0] as () => void;
      cb(); // frame at off 0
      fx.tick(20.04, true);
      cb(); // frame at off 0.04
      fx.tick(20.08, true);
      cb(); // frame at off 0.08
      await flush();
      expect(bitmaps).toHaveLength(3);
      expect(tiles.c1.canvas.style.visibility).not.toBe("visible"); // still inside the first slice: live picture
      fx.tick(20.13, true); // 0.13 -> phase 0.005 -> frame 0
      expect(tiles.c1.ctx.drawImage).toHaveBeenLastCalledWith(bitmaps[0], 0, 0, 640, 360);
      expect(tiles.c1.canvas.style.visibility).toBe("visible");
      fx.tick(20.2, true); // 0.2 -> phase 0.075 -> frame 0.04
      expect(tiles.c1.ctx.drawImage).toHaveBeenLastCalledWith(bitmaps[1], 0, 0, 640, 360);
      fx.tick(20.5, true); // the event ended
      expect(tiles.c1.canvas.style.visibility).not.toBe("visible");
      expect(tiles.c1.ctx.clearRect).toHaveBeenCalled();
      bitmaps.forEach((b) => expect(b.close).toHaveBeenCalled());
    });

    it("pausing clears the canvas and closes the bitmaps", async () => {
      const { fx, tiles, on } = rig({ c1: shot("c1", 15, 25, [stutter]), c2: shot("c2", 25, 30, []) });
      on("c1");
      fx.tick(19.99, true);
      fx.tick(20.0, true);
      (tiles.c1.video.requestVideoFrameCallback.mock.calls[0][0] as () => void)();
      await flush();
      fx.tick(20.2, true);
      expect(tiles.c1.canvas.style.visibility).toBe("visible");
      fx.tick(20.2, false); // paused
      expect(tiles.c1.canvas.style.visibility).not.toBe("visible");
      expect(bitmaps[0].close).toHaveBeenCalled();
    });

    it("without requestVideoFrameCallback the picture passes through", () => {
      const { fx, tiles, on } = rig({ c1: shot("c1", 15, 25, [stutter]), c2: shot("c2", 25, 30, []) });
      delete (tiles.c1.video as unknown as Record<string, unknown>).requestVideoFrameCallback;
      on("c1");
      fx.tick(19.99, true);
      fx.tick(20.2, true);
      expect(tiles.c1.ctx.drawImage).not.toHaveBeenCalled();
      expect(tiles.c1.canvas.style.visibility).not.toBe("visible");
    });
  });

  it("with the switch off the transform is identity and the overlays are hidden (Cameras mode is the same)", () => {
    const { fx, tiles, on } = rig({ c1: shot("c1", 10, 20, [punch, flash]), c2: shot("c2", 20, 30, []) });
    on("c1");
    fx.tick(10, true);
    on("c1", false);
    expect(tiles.c1.box.style.transform).toBe("scale(1)");
    expect(tiles.c1.flash.style.opacity).toBe("0");
    fx.tick(10, true);
    expect(tiles.c1.box.style.transform).toBe("scale(1)");
    fx.setContext({ enabled: true, shot: null, cameraId: null }); // a slate: no effects
    fx.tick(10, true);
    expect(tiles.c1.box.style.transform).toBe("scale(1)");
  });

  it("a tick never re-renders the screen that owns the monitor", () => {
    let renders = 0;
    const program: ProgramState = { shot: shot("c1", 10, 20, [punch]), cameraId: "c1", slate: null, caption: null };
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
      for (let i = 0; i < 100; i++) fxRef!.tick(10 + i * 0.01, true);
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
