import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import type { Shot } from "../api/types";
import type { ProgramState } from "../components/ProgramMonitor";
import { effectFrame, NO_EFFECT, type EffectFrame } from "./effects";

/**
 * Effects in the program monitor. Nothing here sets React state per frame: the screen's clock tick calls
 * `ProgramFx.tick(t, playing)`, which writes `transform`, the flash opacity and the stutter canvas straight
 * to the on-air tile's elements. The frame comes from time alone (`effectFrame`), so a seek or a scrub
 * into the middle of an effect is right at once, and leaving one never leaves a stuck zoom.
 */

/** The elements of one tile that effects write to. `box` wraps the picture (.program-fx), never the caption or slates. */
export interface FxParts {
  box: HTMLElement;
  flash: HTMLElement;
  canvas: HTMLCanvasElement;
}

export interface FxContext {
  /** the Effects in preview switch, and Program mode */
  enabled: boolean;
  /** the shot on air; null over a slate or outside the edit */
  shot: Shot | null;
  cameraId: string | null;
}

/** A tick this far from the last is a seek, not playback (a frame is ~17 ms; a stalled tab can lose a few). */
const SEEK_JUMP_S = 0.25;

type FrameVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: () => void) => number;
  cancelVideoFrameCallback?: (h: number) => void;
};

interface Stutter {
  start: number;
  slice: number;
  /** frames of the first slice, by offset from the event start (seconds, ascending) */
  frames: { off: number; bmp: ImageBitmap }[];
  video: FrameVideo | null;
  handle: number;
  dead: boolean;
  drawn: number;
}

interface TileState {
  scale: number;
  flash: number;
}

export class ProgramFx {
  private tiles = new Map<string, FxParts>();
  private written = new Map<string, TileState>();
  private ctx: FxContext = { enabled: false, shot: null, cameraId: null };
  private t: number | null = null;
  private prevT: number | null = null;
  private playing = false;
  private st: Stutter | null = null;
  /** the tile whose canvas the stutter drew on */
  private stCam: string | null = null;

  register(camId: string, parts: FxParts | null): void {
    if (parts) {
      this.tiles.set(camId, parts);
      this.apply(); // a tile mounted paused inside an effect shows it now, not at the next tick
    } else {
      if (this.stCam === camId) this.endStutter();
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
  tick(t: number, playing: boolean): void {
    this.prevT = this.t;
    this.t = t;
    this.playing = playing;
    this.apply();
  }

  hasTime(): boolean {
    return this.t !== null;
  }

  dispose(): void {
    this.endStutter();
  }

  private apply(): void {
    const { enabled, shot, cameraId } = this.ctx;
    const on = enabled && cameraId !== null && this.tiles.has(cameraId);
    const f = on && this.t !== null ? effectFrame(shot, this.t) : NO_EFFECT;
    for (const [id, parts] of this.tiles) {
      if (on && id === cameraId) this.write(id, parts, f);
      else this.write(id, parts, NO_EFFECT);
    }
    if (!on || this.t === null) return this.endStutter();
    this.stutter(f, cameraId as string, this.t);
  }

  private write(id: string, parts: FxParts, f: EffectFrame): void {
    const was = this.written.get(id);
    if (was && was.scale === f.scale && was.flash === f.flash) return;
    parts.box.style.transform = `scale(${f.scale})`;
    parts.flash.style.opacity = String(f.flash);
    this.written.set(id, { scale: f.scale, flash: f.flash });
  }

  private stutter(f: EffectFrame, cam: string, t: number): void {
    const s = f.stutter;
    // outside an event, paused, or on another tile: nothing is looped
    if (!s || !this.playing) return this.endStutter();
    const jumped = this.prevT === null || t < this.prevT || t - this.prevT > SEEK_JUMP_S;
    if (this.st && (this.st.start !== s.start || jumped || this.stCam !== cam)) this.endStutter();
    if (!this.st) {
      // only an event entered by playing across its start has frames to loop; arriving by a seek passes the picture through
      const entered = !jumped && this.prevT !== null && this.prevT < s.start;
      this.st = { start: s.start, slice: s.slice, frames: [], video: null, handle: 0, dead: false, drawn: -1 };
      this.stCam = cam;
      if (entered) this.capture(this.st, cam);
    }
    this.draw(this.st, cam, t);
  }

  private capture(st: Stutter, cam: string): void {
    const video = this.tiles.get(cam)?.box.querySelector<FrameVideo>("video:not([hidden])") ?? null;
    if (!video || typeof video.requestVideoFrameCallback !== "function" || typeof createImageBitmap !== "function") return;
    st.video = video;
    const onFrame = () => {
      if (st.dead || this.t === null) return;
      const off = this.t - st.start;
      if (off >= st.slice) return; // the slice is complete
      if (off >= 0)
        void createImageBitmap(video).then(
          (bmp) => {
            if (st.dead) bmp.close();
            else st.frames.push({ off, bmp });
          },
          () => {}, // a failed grab just leaves a gap
        );
      st.handle = video.requestVideoFrameCallback!(onFrame);
    };
    st.handle = video.requestVideoFrameCallback(onFrame);
  }

  private draw(st: Stutter, cam: string, t: number): void {
    const parts = this.tiles.get(cam);
    if (!parts) return;
    // the first slice is the live picture itself; the loop starts when it ends
    if (st.frames.length === 0 || t < st.start + st.slice) return;
    const phase = (t - st.start) % st.slice;
    let idx = 0;
    for (let i = 0; i < st.frames.length; i++) {
      if (st.frames[i].off <= phase) idx = i;
      else break;
    }
    if (idx === st.drawn) return;
    const ctx = parts.canvas.getContext("2d");
    if (!ctx) return;
    const bmp = st.frames[idx].bmp;
    if (parts.canvas.width !== bmp.width) parts.canvas.width = bmp.width;
    if (parts.canvas.height !== bmp.height) parts.canvas.height = bmp.height;
    ctx.drawImage(bmp, 0, 0, bmp.width, bmp.height);
    parts.canvas.style.visibility = "visible";
    st.drawn = idx;
  }

  /** Cleared on leaving, seeking or pausing: stop capturing, close the bitmaps, hide the canvas. */
  private endStutter(): void {
    const st = this.st;
    if (!st) return;
    this.st = null;
    st.dead = true;
    if (st.video && st.handle && typeof st.video.cancelVideoFrameCallback === "function") st.video.cancelVideoFrameCallback(st.handle);
    for (const f of st.frames) f.bmp.close();
    st.frames = [];
    const parts = this.stCam ? this.tiles.get(this.stCam) : null;
    this.stCam = null;
    if (parts) {
      const c = parts.canvas;
      try {
        c.getContext("2d")?.clearRect(0, 0, c.width, c.height);
      } catch {
        /* no 2D context: nothing was drawn */
      }
      c.style.visibility = "hidden";
    }
  }
}

/** One ProgramFx per screen; the screen's clock tick calls `fx.tick`. */
export function useProgramFx(): ProgramFx {
  const [fx] = useState(() => new ProgramFx());
  useEffect(() => () => fx.dispose(), [fx]);
  return fx;
}

/** Keeps the effects in step with the program (before paint, so a cut never shows one frame of the old zoom). */
export function useProgramEffects(fx: ProgramFx, enabled: boolean, program: ProgramState | null, initialT = 0): void {
  const shot = program?.cameraId ? program.shot : null;
  const cameraId = program?.cameraId ?? null;
  useLayoutEffect(() => {
    fx.setContext({ enabled, shot, cameraId });
    if (!fx.hasTime()) fx.tick(initialT, false); // paused on a frame before any tick: show it as it is
    // eslint-disable-next-line react-hooks/exhaustive-deps -- initialT only seeds the very first apply
  }, [fx, enabled, shot, cameraId]);
}

// ---- the Effects in preview switch: app-wide, stored in this browser, not undoable (Task 0 spec) ----

export const FX_PREVIEW_KEY = "setcut:fx-preview";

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
