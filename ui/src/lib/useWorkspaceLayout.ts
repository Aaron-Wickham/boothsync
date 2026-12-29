/**
 * The timeline steps' workspace layout, one for all five steps and remembered on this Mac: how wide the side panels are, how
 * tall the picture is, whether the side panels or the picture are folded to a rail, and which side the panels sit
 * on. A layout preset (Edit, Timeline, Watch) sets them in one go; arranging by hand makes it "custom" and is kept
 * as My layout. Storage can be missing or throw (private window, cleared data): every read and write is guarded and
 * the screen still works with the defaults.
 *
 * A drag (the panel's width, the picture's height) is stored once it settles, not on every pixel (lib/storage.ts).
 * The picture's height is kept as it was set and shown no taller than the window allows, on load and whenever
 * the window is resized: a height set on a big screen can't push the timeline off a small one.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { flushStorage, readStored, writeNow, writeSoon } from "./storage";

export type LayoutPreset = "edit" | "timeline" | "watch" | "custom";
export type PanelSide = "right" | "left";

export interface WorkspaceLayout {
  /** the side panels' width (px) */
  sideW: number;
  /** the picture's height cap (px); null: the room the timeline leaves */
  videoH: number | null;
  sideCollapsed: boolean;
  videoCollapsed: boolean;
  side: PanelSide;
  preset: LayoutPreset;
}

/** What My layout restores (a hand-made arrangement, without its preset name). */
export type Arrangement = Omit<WorkspaceLayout, "preset">;

export const SIDE_W = { min: 240, max: 720, def: 320 };
export const VIDEO_H = { min: 140 };
/** The picture and timeline column keeps at least this width beside a wide panel. */
export const MAIN_MIN_W = 480;
/** The timeline keeps at least this much height under a tall picture. */
export const TIMELINE_MIN_H = 132;
/** The chrome around the picture and timeline (app bar, strip, transport, gaps), for the picture's upper limit. */
const CHROME_H = 200;
/** Timeline: a short picture so the lanes get the room. */
export const TIMELINE_PRESET_H = 180;

export const DEFAULT_LAYOUT: WorkspaceLayout = { sideW: SIDE_W.def, videoH: null, sideCollapsed: false, videoCollapsed: false, side: "right", preset: "edit" };

const KEY = "boothsync:layout:all";
const MY_KEY = "boothsync:layout:all:mine";
/** Before every step shared one layout, each kept its own: the first of these found is where the shared one starts. */
const OLD_STEPS = ["cuts", "motion", "drops", "clips", "export"];

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
export const clampSideW = (w: number) => Math.round(clamp(w, SIDE_W.min, SIDE_W.max));
/** The tallest the picture can be in this window, so the timeline keeps its room. */
export const videoMax = (viewportH: number = typeof window === "undefined" ? 900 : window.innerHeight) => Math.max(VIDEO_H.min, viewportH - CHROME_H - TIMELINE_MIN_H);
export const clampVideoH = (h: number, viewportH?: number) => Math.round(clamp(h, VIDEO_H.min, videoMax(viewportH)));

const read = readStored;
/** `settle`: the value comes from a drag, so it is written once the drag settles */
const write = (k: string, v: unknown, settle: boolean) => (settle ? writeSoon(k, v) : writeNow(k, v));

/**
 * A stored layout made safe: unknown or out-of-range values fall back to the defaults, and the picture is
 * no taller than this window allows (`viewportH`: the window's height by default).
 */
export function sanitize(v: unknown, viewportH?: number): WorkspaceLayout {
  if (!v || typeof v !== "object") return DEFAULT_LAYOUT;
  const o = v as Partial<Record<keyof WorkspaceLayout, unknown>>;
  return {
    sideW: typeof o.sideW === "number" && Number.isFinite(o.sideW) ? clampSideW(o.sideW) : SIDE_W.def,
    videoH: typeof o.videoH === "number" && Number.isFinite(o.videoH) ? clampVideoH(o.videoH, viewportH) : null,
    sideCollapsed: o.sideCollapsed === true,
    videoCollapsed: o.videoCollapsed === true,
    side: o.side === "left" ? "left" : "right",
    preset: o.preset === "timeline" || o.preset === "watch" || o.preset === "custom" ? o.preset : "edit",
  };
}

const firstOf = (keys: string[]): unknown => {
  for (const k of keys) {
    const v = read(k);
    if (v) return v;
  }
  return null;
};
export function loadLayout(): WorkspaceLayout {
  return sanitize(firstOf([KEY, ...OLD_STEPS.map((s) => `boothsync:layout:${s}`)]));
}
export function loadMine(): Arrangement | null {
  const v = firstOf([MY_KEY, ...OLD_STEPS.map((s) => `boothsync:layout:${s}:mine`)]);
  if (!v) return null;
  const { preset: _p, ...rest } = sanitize(v);
  return rest;
}

/** A preset applied over the current side (which side the panels sit on is the user's, not the preset's). */
export function presetLayout(p: Exclude<LayoutPreset, "custom">, cur: WorkspaceLayout, viewportH?: number): WorkspaceLayout {
  switch (p) {
    case "edit":
      return { ...DEFAULT_LAYOUT, side: cur.side };
    case "timeline":
      return { ...DEFAULT_LAYOUT, side: cur.side, videoH: TIMELINE_PRESET_H, preset: "timeline" };
    case "watch":
      return { ...DEFAULT_LAYOUT, side: cur.side, videoH: videoMax(viewportH), sideCollapsed: true, preset: "watch" };
  }
}

/**
 * The workspace's rows: the notice, the picture (its set height, or by default whatever the timeline leaves), the
 * divider, the transport, the timeline. `picture`: there is one to show, not folded away.
 */
export const workRows = (videoH: number | null, picture: boolean) =>
  `auto ${!picture ? "auto" : `minmax(${VIDEO_H.min}px, ${videoH === null ? "1fr" : `${videoH}px`})`} auto auto ${!picture || videoH !== null ? `minmax(${TIMELINE_MIN_H}px, 1fr)` : "auto"}`;

export interface WorkspaceApi {
  layout: WorkspaceLayout;
  /** the remembered hand-made arrangement (My layout), null until there is one */
  mine: Arrangement | null;
  setSideW: (w: number) => void;
  /** null: back to the default height */
  setVideoH: (h: number | null) => void;
  toggleSide: () => void;
  setSideCollapsed: (v: boolean) => void;
  toggleVideo: () => void;
  setVideoCollapsed: (v: boolean) => void;
  setSide: (s: PanelSide) => void;
  applyPreset: (p: LayoutPreset) => void;
  reset: () => void;
}

/** The one layout of the timeline steps: the picture and the timeline stay put from step to step. Read synchronously, so the first paint is already right. */
export function useWorkspaceLayout(): WorkspaceApi {
  const [entry, setEntry] = useState(() => ({ layout: loadLayout(), mine: loadMine() }));

  // a drag still settling when the screen goes is written then
  useEffect(() => flushStorage, []);
  // the tallest the picture may be in this window; followed through resizes, changing only when the limit does
  const [maxH, setMaxH] = useState(() => videoMax());
  useEffect(() => {
    const onResize = () => setMaxH(videoMax());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  // what is shown: the stored height, held to the window's limit (the stored one comes back when the window grows)
  const shown = useMemo<WorkspaceLayout>(
    () => (entry.layout.videoH !== null && entry.layout.videoH > maxH ? { ...entry.layout, videoH: maxH } : entry.layout),
    [entry.layout, maxH],
  );

  const update = useCallback(
    (fn: (cur: WorkspaceLayout) => WorkspaceLayout, byHand: boolean, settle = false) => {
      setEntry((cur) => {
        const next = fn(cur.layout);
        let mine = cur.mine;
        let layout = next;
        if (byHand) {
          layout = { ...next, preset: "custom" };
          const { preset: _p, ...arr } = layout;
          mine = arr;
          write(MY_KEY, mine, settle);
        }
        write(KEY, layout, settle);
        return { layout, mine };
      });
    },
    [],
  );

  return useMemo<WorkspaceApi>(
    () => ({
      layout: shown,
      mine: entry.mine,
      // the two a drag calls on every pixel: stored when the drag settles
      setSideW: (w) => update((l) => ({ ...l, sideW: clampSideW(w) }), true, true),
      setVideoH: (h) => update((l) => ({ ...l, videoH: h === null ? null : clampVideoH(h) }), true, true),
      toggleSide: () => update((l) => ({ ...l, sideCollapsed: !l.sideCollapsed }), true),
      setSideCollapsed: (v) => update((l) => ({ ...l, sideCollapsed: v }), true),
      toggleVideo: () => update((l) => ({ ...l, videoCollapsed: !l.videoCollapsed }), true),
      setVideoCollapsed: (v) => update((l) => ({ ...l, videoCollapsed: v }), true),
      setSide: (s) => update((l) => ({ ...l, side: s }), true),
      applyPreset: (p) =>
        update((l) => {
          if (p !== "custom") return presetLayout(p, l);
          const m = entry.mine;
          return m ? { ...m, preset: "custom" } : l;
        }, false),
      reset: () => update(() => DEFAULT_LAYOUT, false),
    }),
    [entry, shown, update],
  );
}
