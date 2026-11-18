import type { Shot } from "../api/types";
import { timeToX, type View } from "./timeline";

export interface MotionWedge {
  key: string;
  /** px on the track; a shot at the edge keeps its whole shape (the row clips it) */
  left: number;
  width: number;
  /** 0..1: this shot's zoom over the biggest zoom in the edit */
  height: number;
  /** in: grows across the shot; out: shrinks */
  dir: "in" | "out";
}

/** One wedge per shot with Motion, in view. Flash is not drawn. */
export function motionWedges(shots: Shot[], view: View, widthPx: number): MotionWedge[] {
  if (widthPx <= 0) return [];
  let max = 0;
  for (const s of shots) for (const e of s.effects) if (e.kind === "motion") max = Math.max(max, Math.abs(e.amount));
  if (max <= 0) return [];
  const out: MotionWedge[] = [];
  for (const s of shots) {
    const m = s.effects.find((e) => e.kind === "motion");
    if (!m || m.end < view.start || m.start > view.end) continue;
    const left = timeToX(m.start, view, widthPx);
    out.push({
      key: String(s.start),
      left,
      width: timeToX(m.end, view, widthPx) - left,
      height: Math.abs(m.amount) / max,
      dir: (m.scale_to ?? 1) >= (m.scale_from ?? 1) ? "in" : "out",
    });
  }
  return out;
}
