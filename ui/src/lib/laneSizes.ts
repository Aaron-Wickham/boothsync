/**
 * The timeline's row heights: every row (Songs, Sections, Music, Cuts, Motion, each camera) has its own, set by
 * dragging its bottom edge; double-click puts that one back. One zoom (`scale`: the row-height slider, ⌥ + scroll,
 * Fit all rows) sits on top of them all. A row can be folded to a thin line with its name, and the cameras folded
 * together into one. Kept per project on this Mac and shown on every step; storage can be missing or throw, and the
 * timeline still works with the design's sizes.
 */
import { createContext, useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { flushStorage, readStored, writeSoon } from "./storage";

export type RowId = "songs" | "sections" | "music" | "room" | "cuts" | "motion" | `cam:${string}`;

export interface LaneSizes {
  /** the zoom over every open row (1: the design's sizes) */
  scale: number;
  /** a row's own height before `scale` (px); absent: the design's */
  rows: Record<string, number>;
  /** rows folded to a line, by id; `CAMERAS` folds all the cameras into one. The Room row is the other way round: it starts folded, and is listed once opened. */
  folded: string[];
  /** the row names' column (px); null: the default */
  headW: number | null;
  /** the least a row can be so its name shows whole (px), by row id; worked out from the names, never stored */
  floor?: Record<string, number>;
}

/** The fold of the whole camera group, in `folded` beside the rows' own ids. */
export const CAMERAS = "cameras";

export const SCALE = { min: 0.5, max: 4 };
export const ROW_PX = { min: 20, max: 240 };
/** A folded row, and the line that heads the cameras (tokens.css --row-folded-h). */
export const FOLDED_PX = 20;
export const RULER_PX = 28;
export const HEAD_W = { min: 160, max: 360, def: 160 };

export const DEFAULT_SIZES: LaneSizes = { scale: 1, rows: {}, folded: [], headW: null };

/** Each fixed row's height token and its size in the design (tokens.css). */
const FIXED: Record<Exclude<RowId, `cam:${string}`>, [string, number]> = {
  songs: ["--song-row-h", 28],
  sections: ["--part-row-h", 24],
  music: ["--master-lane-h", 56],
  room: ["--room-lane-h", 40],
  cuts: ["--edit-lane-h", 32],
  motion: ["--motion-lane-h", 24],
};
const CAMERA_PX = 28;

export const camRow = (cameraId: string): RowId => `cam:${cameraId}`;
const isCam = (row: string) => row.startsWith("cam:");
/** The design's height of a row. */
export const defaultPx = (row: RowId): number => (isCam(row) ? CAMERA_PX : FIXED[row as keyof typeof FIXED][1]);
const isRow = (k: string) => isCam(k) || k in FIXED;

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
export const clampRow = (px: number) => Math.round(clamp(px, ROW_PX.min, ROW_PX.max));
export const clampScale = (s: number) => clamp(s, SCALE.min, SCALE.max);
export const clampHeadW = (w: number) => Math.round(clamp(w, HEAD_W.min, HEAD_W.max));

export const isFolded = (s: LaneSizes, id: string) => s.folded.includes(id) !== (id === "room");
/** The rows folded now, for the timeline's `data-folded`. */
export const foldedRows = (s: LaneSizes, room: boolean): string[] => [...s.folded.filter((id) => id !== "room"), ...(room && isFolded(s, "room") ? ["room"] : [])];
/** The shortest an open row can be: its name still shows whole. */
export const minPx = (s: LaneSizes, row: RowId) => Math.max(ROW_PX.min, s.floor?.[row] ?? 0);
const openPx = (s: LaneSizes, row: RowId, scale = s.scale) => Math.max(minPx(s, row), clampRow((s.rows[row] ?? defaultPx(row)) * scale));
/** How tall a row is now (px). */
export const rowPx = (s: LaneSizes, row: RowId) => (isFolded(s, row) ? FOLDED_PX : openPx(s, row));

/** The CSS variable a row's head and track take their height from; a camera's goes by its place in the list. */
export const rowVar = (row: RowId, cameraIds: readonly string[]): string => (isCam(row) ? `--cam-h-${cameraIds.indexOf(row.slice(4))}` : FIXED[row as keyof typeof FIXED][0]);

/** The variables the timeline sets on itself. A fixed row at the design's size sets nothing: tokens.css stays the source. */
export function laneVars(s: LaneSizes, cameraIds: readonly string[] = []): CSSProperties {
  const out: Record<string, string> = {};
  for (const row of Object.keys(FIXED) as RowId[]) {
    const px = rowPx(s, row);
    // the Room row's token is its folded height
    if (px !== (row === "room" ? FOLDED_PX : defaultPx(row))) out[rowVar(row, cameraIds)] = `${px}px`;
  }
  for (const id of cameraIds) out[rowVar(camRow(id), cameraIds)] = `${rowPx(s, camRow(id))}px`;
  return out as CSSProperties;
}

/** The rows a timeline shows, top to bottom; with the cameras folded together, their rows are not among them. `songs`: off for one clip's own timeline. */
export function rowsShown(s: LaneSizes, cameraIds: readonly string[], cuts: boolean, motion: boolean, songs = true, room = false): RowId[] {
  return [...(songs ? (["songs", "sections"] as const) : []), "music", ...(room ? (["room"] as const) : []), ...(cuts ? (["cuts"] as const) : []), ...(motion ? (["motion"] as const) : []), ...(cameraGroup(cameraIds) && isFolded(s, CAMERAS) ? [] : cameraIds.map(camRow))];
}
/** Two cameras or more have a line of their own above them, which folds them all. */
export const cameraGroup = (cameraIds: readonly string[]) => cameraIds.length > 1;

/** How tall the camera rows and their line are together. Steps that don't show them lend this to the Music row. */
export const camerasPx = (s: LaneSizes, cameraIds: readonly string[]) =>
  (cameraGroup(cameraIds) ? FOLDED_PX : 0) + (cameraGroup(cameraIds) && isFolded(s, CAMERAS) ? 0 : cameraIds.reduce((n, id) => n + rowPx(s, camRow(id)), 0));
/** The one row that says what is wrong with a camera (tokens.css --lane-h). */
export const PROBLEM_PX = CAMERA_PX;
/** The Light row (tokens.css --light-lane-h): the Colour step takes it from the Music row. */
export const LIGHT_PX = 24;
/** The To check row (tokens.css --check-lane-h): there only while something is left to check. */
export const CHECK_PX = 24;

/** The timeline's height with every row at the design's size: what it gets until the picture's divider is dragged. */
export const defaultHeight = (cameraIds: readonly string[], cuts: boolean, motion: boolean, songs = true, room = false, floor?: LaneSizes["floor"]) => {
  const s = { ...DEFAULT_SIZES, floor };
  return RULER_PX + (cameraGroup(cameraIds) ? FOLDED_PX : 0) + rowsShown(s, cameraIds, cuts, motion, songs, room).reduce((n, r) => n + rowPx(s, r), 0);
};

/**
 * Every open row taller or shorter together, so `rows` fill `room` px exactly: the rows keep their proportions,
 * and the few px that rounding leaves go to the tallest one. Rows at their smallest that still don't fit scroll.
 */
export function fitRows(s: LaneSizes, rows: readonly RowId[], room: number): LaneSizes {
  const open = rows.filter((r) => !isFolded(s, r));
  const left = room - (rows.length - open.length) * FOLDED_PX;
  if (!open.length || left <= 0) return s;
  const total = (k: number) => open.reduce((n, r) => n + openPx(s, r, k), 0);
  let lo = SCALE.min;
  let hi = SCALE.max;
  if (total(hi) <= left) lo = hi;
  else
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (total(mid) <= left) lo = mid;
      else hi = mid;
    }
  const next = { ...s, scale: lo };
  const spare = left - total(lo);
  if (spare <= 0) return next;
  const tallest = open.reduce((a, b) => (openPx(next, b) > openPx(next, a) ? b : a));
  return { ...next, rows: { ...s.rows, [tallest]: clampRow(openPx(next, tallest) + spare) / lo } };
}

/** The row-height slider's place (0 to 100) for a scale, and back: even steps feel even at both ends. */
const SPAN = Math.log(SCALE.max / SCALE.min);
export const scaleToSlider = (scale: number) => (Math.log(clampScale(scale) / SCALE.min) / SPAN) * 100;
export const sliderToScale = (pos: number) => clampScale(SCALE.min * Math.exp((clamp(pos, 0, 100) / 100) * SPAN));

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function sanitizeSizes(v: unknown): LaneSizes {
  if (!v || typeof v !== "object") return DEFAULT_SIZES;
  const o = v as { scale?: unknown; rows?: unknown; folded?: unknown; headW?: unknown };
  const scale = num(o.scale) ? clampScale(o.scale) : 1;
  const rows: LaneSizes["rows"] = {};
  if (o.rows && typeof o.rows === "object")
    for (const [k, px] of Object.entries(o.rows)) if (isRow(k) && num(px)) rows[k] = clamp(px, ROW_PX.min / SCALE.max, ROW_PX.max / SCALE.min);
  return {
    scale,
    rows,
    folded: Array.isArray(o.folded) ? [...new Set(o.folded.filter((k): k is string => typeof k === "string" && (k === CAMERAS || isRow(k))))] : [],
    headW: num(o.headW) ? clampHeadW(o.headW) : null,
  };
}

/** Per project (lib/storage PROJECT_KEYS): the cameras are the project's own. */
const keyOf = (projectId: string) => `boothsync:lanes:${projectId}`;
const load = (projectId: string) => sanitizeSizes(readStored(keyOf(projectId)));

export interface LaneSizesApi {
  sizes: LaneSizes;
  setScale: (s: number) => void;
  /** multiply every open row's height (⌥ + scroll) */
  scaleBy: (k: number) => void;
  /** a row's height as it should look now (px); null: back to its default */
  setRow: (row: RowId, px: number | null) => void;
  /** fold or reopen a row, or all the cameras (`CAMERAS`) */
  toggleFold: (id: string) => void;
  /** the rows on screen fill this many px */
  fit: (rows: readonly RowId[], room: number) => void;
  /** every row open, at the design's height */
  resetRows: () => void;
  setHeadW: (w: number | null) => void;
}

/** What a row's head needs to size and fold itself (components/TrackHead). */
export interface RowTools extends LaneSizesApi {
  cameraIds: readonly string[];
  /** px the Music row has from the camera rows this step doesn't show; never saved as its own height */
  lent: number;
}
export const RowToolsContext = createContext<RowTools | null>(null);

export function useLaneSizes(projectId: string, nameFloor?: (headW: number | null) => Record<string, number>): LaneSizesApi {
  const [entry, setEntry] = useState(() => ({ projectId, sizes: load(projectId) }));
  // another project under the same screen: its own rows, before anything is drawn
  let cur = entry;
  if (entry.projectId !== projectId) {
    cur = { projectId, sizes: load(projectId) };
    setEntry(cur);
  }
  const stored = cur.sizes;
  const sizes = useMemo(() => (nameFloor ? { ...stored, floor: nameFloor(stored.headW) } : stored), [stored, nameFloor]);
  // a change still settling when the screen goes is written then
  useEffect(() => flushStorage, []);
  const update = useCallback(
    (fn: (s: LaneSizes) => LaneSizes) =>
      setEntry((e) => {
        const next = fn(e.sizes);
        // drags and sliders: stored once the changes settle, not on every step (lib/storage.ts)
        writeSoon(keyOf(e.projectId), next);
        return { ...e, sizes: next };
      }),
    [],
  );
  return useMemo(
    () => ({
      sizes,
      setScale: (s) => update((c) => ({ ...c, scale: clampScale(s) })),
      scaleBy: (k) => update((c) => ({ ...c, scale: clampScale(c.scale * k) })),
      setRow: (row, px) =>
        update((c) => {
          const rows = { ...c.rows };
          if (px === null) delete rows[row];
          else rows[row] = clampRow(px) / c.scale;
          return { ...c, rows };
        }),
      toggleFold: (id) => update((c) => ({ ...c, folded: c.folded.includes(id) ? c.folded.filter((x) => x !== id) : [...c.folded, id] })),
      fit: (rows, room) =>
        update((c) => {
          const { floor: _names, ...next } = fitRows({ ...c, floor: sizes.floor }, rows, room);
          return next;
        }),
      // Room starts folded: listed, it is open (isFolded)
      resetRows: () => update((c) => ({ ...DEFAULT_SIZES, folded: ["room"], headW: c.headW })),
      setHeadW: (w) => update((c) => ({ ...c, headW: w === null ? null : clampHeadW(w) })),
    }),
    [sizes, update],
  );
}
