/** ProgramFx writes the Motion styles straight to the on-air tile: the window's move (aim, pan, whip) and the flash, outside React. */
import { describe, expect, it } from "vitest";
import type { Shot, ShotEffect } from "../api/types";
import { flashFilter, ProgramFx, windowTransform } from "./useProgramEffects";

const shot = (effects: ShotEffect[], over: Partial<Shot> = {}): Shot => ({
  start: 0, end: 10, camera_id: "c1", recording_id: "r1", locked: false, part_id: null, cut: "beat", alive: 1, flags: [], effects, ...over,
});

describe("windowTransform", () => {
  it("the middle is a plain scale; a window off the middle moves the picture by s (0.5 − c)", () => {
    expect(windowTransform(1.2)).toBe("scale(1.2)");
    expect(windowTransform(1.2, 0.4, 0.5)).toBe("translate(12%, 0%) scale(1.2)");
    expect(windowTransform(2, 0.75, 0.25)).toBe("translate(-50%, 50%) scale(2)");
  });
  it("the flash greys the picture out and lifts it to white", () => {
    expect(flashFilter(0)).toBe("");
    expect(flashFilter(1)).toBe("contrast(0.000) brightness(2.000)");
  });
});

describe("ProgramFx with Motion styles", () => {
  it("writes the keyed window and the flash to the on-air tile, and clears them after", () => {
    const fx = new ProgramFx();
    const box = document.createElement("div");
    fx.register("c1", { box });
    const aim: ShotEffect = { kind: "motion", start: 0, end: 10, amount: 0.2, scale_from: 1.2, scale_to: 1.2, style: "aim", keys: [{ t: 0, scale: 1.2, x: 0.45, y: 0.5 }, { t: 10, scale: 1.2, x: 0.45, y: 0.5 }] };
    const flash: ShotEffect = { kind: "motion", start: 0, end: 0.2, amount: 1, scale_from: null, scale_to: null, style: "flash" };
    fx.setContext({ enabled: true, shot: shot([aim, flash]), cameraId: "c1" });
    fx.tick(0.1);
    expect(box.style.transform).toBe("translate(6%, 0%) scale(1.2)");
    expect(box.style.filter).toBe("contrast(0.5) brightness(1.5)");
    fx.tick(5);
    expect(box.style.filter).toBe("");
    fx.setContext({ enabled: false, shot: shot([aim]), cameraId: "c1" });
    expect(box.style.transform).toBe("scale(1)");
  });

  it("a punch-in with no event still shows its crop", () => {
    const fx = new ProgramFx();
    const box = document.createElement("div");
    fx.register("c1", { box });
    fx.setContext({ enabled: true, shot: shot([], { punch: 1.25 }), cameraId: "c1" });
    fx.tick(3);
    expect(box.style.transform).toBe("scale(1.25)");
  });
});
