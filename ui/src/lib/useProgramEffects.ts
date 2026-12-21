import { useCallback, useLayoutEffect, useState, useSyncExternalStore } from "react";
import type { Shot } from "../api/types";
import type { ProgramState } from "../components/ProgramMonitor";
import { effectFrame, NO_EFFECT, type EffectFrame } from "./effects";

/**
 * Effects in the program monitor. Nothing here sets React state per frame: the screen's clock tick calls
 * `ProgramFx.tick(t)`, which writes `transform` straight
 * to the on-air tile's element. The frame comes from time alone (`effectFrame`), so a seek or a scrub
 * into the middle of an effect is right at once, and leaving one never leaves a stuck zoom.
 */

/**
 * With a clip open, where the 9:16 window sits on the tile (fractions of the tile's width): the picture
 * zooms around the window's centre (`centre`, its transform-origin) and moves by `offset`, so the window
 * holds still while zooming (lib/verticalWindow.ts).
 */
export interface Frame {
  offset: number;
  centre: number;
}

/** The frame of the on-air shot at t for its Motion scale; null to zoom around the picture's centre. */
export type FrameFn = (shot: Shot, t: number, scale: number) => Frame | null;

/** The elements of one tile that effects write to. `box` wraps the picture (.program-fx), never the caption or slates. */
export interface FxParts {
  box: HTMLElement;
}

export interface FxContext {
  /** the Effects in preview switch, and Program mode */
  enabled: boolean;
  /** the shot on air; null over a slate or outside the edit */
  shot: Shot | null;
  cameraId: string | null;
  /** a clip is open: the window's frame per tick */
  frame?: FrameFn | null;
}

interface TileState {
  scale: number;
  offset: number;
  centre: number | null;
  x: number;
  y: number;
  flash: number;
}

/** A white fade over the picture without another element: grey it out (contrast) and lift it to white (brightness). */
export const flashFilter = (f: number): string => (f > 0 ? `contrast(${(1 - f).toFixed(3)}) brightness(${(1 + f).toFixed(3)})` : "");

/**
 * The picture's transform for a zoom `s` with the window's centre at (x, y) (fractions of the picture) and
 * the box's transform-origin in the middle: a point p lands at 0.5 + s (p − c), so the box moves by s (0.5 − c).
 */
export function windowTransform(s: number, x = 0.5, y = 0.5): string {
  if (Math.abs(x - 0.5) < 1e-9 && Math.abs(y - 0.5) < 1e-9) return `scale(${s})`;
  const tx = +(s * (0.5 - x) * 100).toFixed(4);
  const ty = +(s * (0.5 - y) * 100).toFixed(4);
  return `translate(${tx}%, ${ty}%) scale(${s})`;
}

export class ProgramFx {
  private tiles = new Map<string, FxParts>();
  private written = new Map<string, TileState>();
  private ctx: FxContext = { enabled: false, shot: null, cameraId: null };
  private t: number | null = null;

  register(camId: string, parts: FxParts | null): void {
    if (parts) {
      this.tiles.set(camId, parts);
      this.apply(); // a tile mounted paused inside an effect shows it now, not at the next tick
    } else {
      this.tiles.delete(camId);
      this.written.delete(camId);
    }
  }

  /** The program changed (another shot or camera, the switch, the mode). Re-applies at the last time, before paint. */
  setContext(ctx: FxContext): void {
    this.ctx = ctx;
    this.apply();
  }

  /** Every clock tick and every seek. */
  tick(t: number): void {
    this.t = t;
    this.apply();
  }

  hasTime(): boolean {
    return this.t !== null;
  }

  /**
   * The frame comes from the on-air shot's own events with progress clamped, so a tick just past a cut
   * (the clock moved on, the tile has not switched yet) writes that shot's end scale, never 1.
   */
  private apply(): void {
    const { enabled, shot, cameraId, frame } = this.ctx;
    const on = enabled && cameraId !== null && this.tiles.has(cameraId);
    const f = on && this.t !== null ? effectFrame(shot, this.t) : NO_EFFECT;
    // at zoom 1 the window needs no move: the picture is drawn as it is
    const fr = on && frame && shot && this.t !== null && f.scale !== 1 ? frame(shot, this.t, f.scale) : null;
    for (const [id, parts] of this.tiles) {
      if (on && id === cameraId) this.write(id, parts, f, fr);
      else this.write(id, parts, NO_EFFECT, null);
    }
  }

  private write(id: string, parts: FxParts, f: EffectFrame, fr: Frame | null): void {
    const was = this.written.get(id);
    const offset = fr?.offset ?? 0;
    const centre = fr?.centre ?? null;
    // a clip's 9:16 window places itself (fr); the set's picture follows the event's window (aim, pan, whip)
    const x = fr ? 0.5 : (f.x ?? 0.5);
    const y = fr ? 0.5 : (f.y ?? 0.5);
    const flash = f.flash ?? 0;
    if (was && was.scale === f.scale && was.offset === offset && was.centre === centre && was.x === x && was.y === y && was.flash === flash) return;
    parts.box.style.transform = fr ? `translateX(${offset * 100}%) scale(${f.scale})` : windowTransform(f.scale, x, y);
    parts.box.style.transformOrigin = centre === null ? "" : `${centre * 100}% 50%`;
    if (flash !== (was?.flash ?? 0)) parts.box.style.filter = flashFilter(flash);
    this.written.set(id, { scale: f.scale, offset, centre, x, y, flash });
  }
}

/** One ProgramFx per screen; the screen's clock tick calls `fx.tick`. */
export function useProgramFx(): ProgramFx {
  const [fx] = useState(() => new ProgramFx());
  return fx;
}

/** Keeps the effects in step with the program (before paint, so a cut never shows one frame of the old zoom). */
export function useProgramEffects(fx: ProgramFx, enabled: boolean, program: ProgramState | null, initialT = 0, frame: FrameFn | null = null): void {
  const shot = program?.cameraId ? program.shot : null;
  const cameraId = program?.cameraId ?? null;
  useLayoutEffect(() => {
    fx.setContext({ enabled, shot, cameraId, frame });
    if (!fx.hasTime()) fx.tick(initialT); // paused on a frame before any tick: show it as it is
    // eslint-disable-next-line react-hooks/exhaustive-deps -- initialT only seeds the very first apply
  }, [fx, enabled, shot, cameraId, frame]);
}

// ---- the Effects in preview switch: app-wide, stored in this browser, not undoable (Task 0 spec) ----

export const FX_PREVIEW_KEY = "boothsync:fx-preview";

const listeners = new Set<() => void>();
let memory: "on" | "off" | null = null; // when localStorage is blocked

function readStored(): "on" | "off" | null {
  try {
    const v = localStorage.getItem(FX_PREVIEW_KEY);
    return v === "on" || v === "off" ? v : null;
  } catch {
    return memory;
  }
}

function reducedMotion(): boolean {
  try {
    return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/** "on", "off" (their choice) or "off-reduced" (no choice yet and the Mac is set to reduce motion). */
type PreviewState = "on" | "off" | "off-reduced";
function snapshot(): PreviewState {
  const s = readStored();
  if (s) return s;
  return reducedMotion() ? "off-reduced" : "on";
}

export function setFxPreview(on: boolean): void {
  memory = on ? "on" : "off";
  try {
    localStorage.setItem(FX_PREVIEW_KEY, memory);
  } catch {
    /* kept in memory for this session */
  }
  listeners.forEach((l) => l());
}

/** Test hook: forget the in-memory fallback. */
export function resetFxPreview(): void {
  memory = null;
  listeners.forEach((l) => l());
}

export interface FxPreview {
  on: boolean;
  /** why it is off: their choice, or the system's reduced-motion setting (the help line names it) */
  reason: "user" | "reduced-motion" | null;
  set: (on: boolean) => void;
  toggle: () => void;
}

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => void listeners.delete(cb);
};

export function useFxPreview(): FxPreview {
  const s = useSyncExternalStore(subscribe, snapshot, () => "on" as PreviewState);
  const on = s === "on";
  const toggle = useCallback(() => setFxPreview(snapshot() !== "on"), []);
  return { on, reason: on ? null : s === "off-reduced" ? "reduced-motion" : "user", set: setFxPreview, toggle };
}
