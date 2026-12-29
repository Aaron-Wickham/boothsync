import type { AnalysisData, Edit, EffectSettings, Shot } from "../api/types";
import type { MotionStyle } from "../api/types";
import { motionEvents, motionStyles } from "./effects";
import { cutLabel, cutMotionLine, MOTION_TOP, motionZoom, type CamZoom } from "./ladder";
import { timeToX, type View } from "./timeline";

type Data = Pick<AnalysisData, "songs" | "parts" | "drops">;

/** One stretch of a cut's Motion: a cut holding a drop past its start has two (before the drop, from it). */
export interface MotionPiece {
  /** 0..1 across the cut */
  left: number;
  width: number;
  /** 0..1: this stretch's zoom over the biggest a preset reaches (High on a drop, MOTION_TOP) */
  height: number;
  dir: "in" | "out";
}

export interface MotionWedge {
  key: string;
  shot: Shot;
  /** px on the track; a cut at the edge keeps its whole shape (the row clips it) */
  left: number;
  width: number;
  /** 0..1: this cut's zoom over the biggest a preset reaches (High on a drop: 9%); 0 when Motion is off there */
  height: number;
  /** in: grows across the cut; out: shrinks */
  dir: "in" | "out";
  /** more than one stretch when a drop falls inside the cut (each its own wedge); else empty */
  pieces: MotionPiece[];
  /** the cut has its own Motion (the accent dot) */
  own: boolean;
  /** "Cut 7" */
  label: string;
  /** "Zoom in 6% · from All drops" (the ladder's words); "" without the song map */
  text: string;
  /** how the cut's Motion moves beyond a straight zoom (aim, pan, snap, pulse, whip, flash) */
  styles: MotionStyle[];
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;
const heightOf = (z: number) => round3(Math.min(1, Math.abs(z) / MOTION_TOP));

/**
 * One wedge per cut in view (the Motion row, spec §5.3). With the song map the zoom and the words come
 * from the ladder (lib/ladder), so they follow a change at once; without it, from the engine's Motion.
 * `cams`: each camera's zoom (Full / Half / Off). `caps`: the most Keep sharp lets each camera zoom (0.05 = 5%).
 */
export function motionWedges(shots: Shot[], view: View, widthPx: number, fx: EffectSettings | null, data: Data | null, edit: Pick<Edit, "shots"> | null, cams?: CamZoom | null, caps?: CamZoom | null): MotionWedge[] {
  if (widthPx <= 0) return [];
  const out: MotionWedge[] = [];
  for (const s of shots) {
    if (s.end < view.start || s.start > view.end) continue;
    const evs = motionEvents(s);
    const ev = evs[0];
    const camera = s.camera_id != null;
    const asked = !camera ? 0 : fx && data ? motionZoom(s, fx, data, cams) : (ev?.amount ?? 0);
    const cap = camera ? (caps?.[s.camera_id!] ?? Infinity) : Infinity;
    const z = Math.min(asked, cap);
    const left = timeToX(s.start, view, widthPx);
    const dir = ev && (ev.scale_to ?? 1) < (ev.scale_from ?? 1) ? "out" : "in";
    const len = s.end - s.start;
    // a drop inside the cut: each stretch as the engine placed it
    const pieces: MotionPiece[] =
      evs.length > 1 && len > 0
        ? evs.map((e) => ({
            left: round3((e.start - s.start) / len),
            width: round3((e.end - e.start) / len),
            height: heightOf(e.amount),
            dir: (e.scale_to ?? 1) < (e.scale_from ?? 1) ? "out" : "in",
          }))
        : [];
    const line = !camera ? "No Motion · no camera" : asked > 0 && cap <= 0 ? "Stays still · Keep sharp" : fx && data ? cutMotionLine(s, fx, data, dir, cams) : "";
    out.push({
      key: String(s.start),
      shot: s,
      left,
      width: timeToX(s.end, view, widthPx) - left,
      height: heightOf(z),
      dir,
      pieces,
      own: s.motion != null,
      label: edit ? cutLabel(s, edit) : "Cut",
      text: pieces.length && line ? `${line} · out from the drop` : line,
      styles: motionStyles(s),
    });
  }
  return out;
}
