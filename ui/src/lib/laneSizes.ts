/**
 * The timeline's lane heights, like Premiere: one size for every lane (S, M, L, or ⌥ + scroll in between), each
 * lane's own height on top (drag its bottom edge; double-click puts it back), and the lane names' column width.
 * Kept on this Mac; storage can be missing or throw, and the timeline still works with the defaults.
 */
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import type { TimelineRow } from "./stepRows";
import { flushStorage, readStored, writeSoon } from "./storage";

export interface LaneSizes {
  /** every lane's height, times its own (1: the design's sizes) */
  scale: number;
  /** a lane's own factor on top of `scale` (absent: 1) */
  rows: Partial<Record<TimelineRow, number>>;
  /** the lane names' column (px); null: the default */
  headW: number | null;
}

export const SCALE = { min: 0.6, max: 2.5 };
export const ROW_FACTOR = { min: 0.5, max: 4 };
export const HEAD_W = { min: 120, max: 360, def: 180 };
export const DENSITY = { S: 0.75, M: 1, L: 1.4 } as const;
export type Density = keyof typeof DENSITY;

export const DEFAULT_SIZES: LaneSizes = { scale: 1, rows: {}, headW: null };

/** Each row's height tokens and their sizes in the design (tokens.css), tall and short alike. */
const ROW_VARS: Record<TimelineRow, [string, number][]> = {
  sections: [
    ["--song-row-h", 24],
    ["--part-row-h", 32],
  ],
  music: [
    ["--master-lane-h", 64],
    ["--master-lane-short-h", 32],
  ],
  cuts: [
    ["--edit-lane-h", 40],
    ["--edit-lane-short-h", 28],
  ],
  motion: [
    ["--motion-lane-h", 40],
    ["--motion-lane-short-h", 20],
  ],
  cameras: [
    ["--lane-h", 40],
    ["--cam-line-h", 40],
  ],
};
export const LANE_ROWS = Object.keys(ROW_VARS) as TimelineRow[];

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const round2 = (n: number) => Math.round(n * 100) / 100;
export const clampScale = (s: number) => round2(clamp(s, SCALE.min, SCALE.max));
export const clampFactor = (f: number) => round2(clamp(f, ROW_FACTOR.min, ROW_FACTOR.max));
export const clampHeadW = (w: number) => Math.round(clamp(w, HEAD_W.min, HEAD_W.max));

/** The CSS variables the timeline sets on itself; empty for the defaults, so tokens.css stays the source. */
export function laneVars(s: LaneSizes): CSSProperties {
  const out: Record<string, string> = {};
  for (const row of LANE_ROWS) {
    const f = s.scale * (s.rows[row] ?? 1);
    if (Math.abs(f - 1) < 1e-6) continue;
    for (const [name, px] of ROW_VARS[row]) out[name] = `${Math.max(12, Math.round(px * f))}px`;
  }
  if (s.headW !== null) out["--lane-head-w"] = `${s.headW}px`;
  return out as CSSProperties;
}

/** The S / M / L the scale matches, if any. */
export function densityOf(scale: number): Density | null {
  return (Object.keys(DENSITY) as Density[]).find((k) => Math.abs(DENSITY[k] - scale) < 1e-6) ?? null;
}

export function sanitizeSizes(v: unknown): LaneSizes {
  if (!v || typeof v !== "object") return DEFAULT_SIZES;
  const o = v as { scale?: unknown; rows?: unknown; headW?: unknown };
  const rows: LaneSizes["rows"] = {};
  if (o.rows && typeof o.rows === "object") {
    for (const r of LANE_ROWS) {
      const f = (o.rows as Record<string, unknown>)[r];
      if (typeof f === "number" && Number.isFinite(f)) rows[r] = clampFactor(f);
    }
  }
  return {
    scale: typeof o.scale === "number" && Number.isFinite(o.scale) ? clampScale(o.scale) : 1,
    rows,
    headW: typeof o.headW === "number" && Number.isFinite(o.headW) ? clampHeadW(o.headW) : null,
  };
}

const KEY = "boothsync:lanes";
function load(): LaneSizes {
  const raw = readStored(KEY);
  return raw ? sanitizeSizes(raw) : DEFAULT_SIZES;
}
/** Lane sizes change by drag and by ⌥ + scroll: stored once the changes settle, not on every step (lib/storage.ts). */
const save = (s: LaneSizes) => writeSoon(KEY, s);

export interface LaneSizesApi {
  sizes: LaneSizes;
  setScale: (s: number) => void;
  /** multiply every lane's height (⌥ + scroll) */
  scaleBy: (k: number) => void;
  setRow: (row: TimelineRow, factor: number | null) => void;
  setHeadW: (w: number | null) => void;
}

export function useLaneSizes(): LaneSizesApi {
  const [sizes, setSizes] = useState<LaneSizes>(load);
  // a change still settling when the screen goes is written then
  useEffect(() => flushStorage, []);
  const update = useCallback((fn: (s: LaneSizes) => LaneSizes) => {
    setSizes((cur) => {
      const next = fn(cur);
      save(next);
      return next;
    });
  }, []);
  return useMemo(
    () => ({
      sizes,
      setScale: (s) => update((c) => ({ ...c, scale: clampScale(s) })),
      scaleBy: (k) => update((c) => ({ ...c, scale: clampScale(c.scale * k) })),
      setRow: (row, f) =>
        update((c) => {
          const rows = { ...c.rows };
          if (f === null || Math.abs(f - 1) < 1e-6) delete rows[row];
          else rows[row] = clampFactor(f);
          return { ...c, rows };
        }),
      setHeadW: (w) => update((c) => ({ ...c, headW: w === null ? null : clampHeadW(w) })),
    }),
    [sizes, update],
  );
}
