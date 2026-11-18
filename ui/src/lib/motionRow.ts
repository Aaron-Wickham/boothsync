import type { AnalysisData, Edit, EffectSettings, Shot } from "../api/types";
import { cutLabel, cutMotionLine, MOTION_MAX, motionZoom } from "./ladder";
import { timeToX, type View } from "./timeline";

type Data = Pick<AnalysisData, "songs" | "parts" | "drops">;

export interface MotionWedge {
  key: string;
  shot: Shot;
  /** px on the track; a cut at the edge keeps its whole shape (the row clips it) */
  left: number;
  width: number;
  /** 0..1: this cut's zoom over the biggest Motion can be (12%); 0 when Motion is off there */
  height: number;
  /** in: grows across the cut; out: shrinks */
  dir: "in" | "out";
  /** the cut has its own Motion (the amber dot) */
  own: boolean;
  /** "Cut 7" */
  label: string;
  /** "Zoom in 6% · from All drops" (the ladder's words); "" without the song map */
  text: string;
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;

/**
 * One wedge per cut in view (the Motion row, spec §5.3). With the song map the zoom and the words come
 * from the ladder (lib/ladder), so they follow a change at once; without it, from the engine's Motion.
 */
export function motionWedges(shots: Shot[], view: View, widthPx: number, fx: EffectSettings | null, data: Data | null, edit: Pick<Edit, "shots"> | null): MotionWedge[] {
  if (widthPx <= 0) return [];
  const out: MotionWedge[] = [];
  for (const s of shots) {
    if (s.end < view.start || s.start > view.end) continue;
    const ev = s.effects.find((e) => e.kind === "motion");
    const camera = s.camera_id != null;
    const z = !camera ? 0 : fx && data ? motionZoom(s, fx, data) : (ev?.amount ?? 0);
    const left = timeToX(s.start, view, widthPx);
    const dir = ev && (ev.scale_to ?? 1) < (ev.scale_from ?? 1) ? "out" : "in";
    out.push({
      key: String(s.start),
      shot: s,
      left,
      width: timeToX(s.end, view, widthPx) - left,
      height: round3(Math.min(1, Math.abs(z) / MOTION_MAX)),
      dir,
      own: s.motion != null,
      label: edit ? cutLabel(s, edit) : "Cut",
      text: !camera ? "No Motion · no camera" : fx && data ? cutMotionLine(s, fx, data, dir) : "",
    });
  }
  return out;
}
