/**
 * The generated edit: pure helpers over the engine's shots (types in ../api/types, state in
 * ./useEdit). Shot geometry reuses the coverage block geometry.
 */
import type { Camera, Edit, EditSettingsPatch, EditView, Shot, ShotOp } from "../api/types";
import { blockGeometry, type View } from "./timeline";

/** The shot playing at master time `t`: `start <= t < end`. Null before the first shot, at or after the end. */
export function shotAt(shots: Shot[], t: number): Shot | null {
  let lo = 0;
  let hi = shots.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = shots[mid];
    if (t < s.start) hi = mid - 1;
    else if (t >= s.end) lo = mid + 1;
    else return s;
  }
  return null;
}

// ---- camera colour ------------------------------------------------------------------------------------

/** DESIGN.md "Camera palette": --cam-1 … --cam-6. */
export const CAM_COLORS = 6;
/** For a camera that is gone, or a shot with no camera. Never a camera colour. */
export const NO_CAMERA_COLOR = "var(--text-muted)";

/** 1-based position of the camera in the project's camera list (colour comes from this, never the label); null if gone. */
export function cameraNumber(cameras: Camera[], id: string | null): number | null {
  if (id == null) return null;
  const i = cameras.findIndex((c) => c.id === id);
  return i < 0 ? null : i + 1;
}

/** The CSS var of the camera's colour: `var(--cam-((n - 1) mod 6 + 1))`. Camera 7+ wraps: see cameraReuses. */
export function cameraColor(cameras: Camera[], id: string | null): string {
  const n = cameraNumber(cameras, id);
  return n === null ? NO_CAMERA_COLOR : `var(--cam-${((n - 1) % CAM_COLORS) + 1})`;
}

/** Camera 7+ shares a colour with an earlier camera and also wears the `--cam-pattern` lines. */
export function cameraReuses(cameras: Camera[], id: string | null): boolean {
  const n = cameraNumber(cameras, id);
  return n !== null && n > CAM_COLORS;
}

// ---- geometry -----------------------------------------------------------------------------------------

/** A shot's box in the view, plus whether it runs past the view's left / right edge (`.clip-l` / `.clip-r`). */
export function shotGeometry(shot: Pick<Shot, "start" | "end">, view: View, widthPx: number) {
  return {
    ...blockGeometry(shot, view, widthPx),
    clipL: shot.start < view.start,
    clipR: shot.end > view.end,
  };
}

// ---- undo labels (UX spec, "Undo labels") -------------------------------------------------------------

const EPS = 1e-6;
const shots_ = (n: number) => `${n} shot${n === 1 ? "" : "s"}`;
export const overlapping = (shots: Shot[], start: number, end: number): number =>
  shots.filter((s) => s.end > start + EPS && s.start < end - EPS).length;

export const GENERATE_LABEL = "Generate edit";
export const REROLL_ALL_LABEL = "Re-roll all";
export const EFFECTS_LABEL = "Change effects";
export const UPDATE_LABEL = "Update edit";
export const rerollLabel = (n: number) => `Re-roll ${shots_(n)}`;

export function opsLabel(ops: ShotOp[], shots: Shot[]): string {
  const first = ops[0];
  if (!first) return "Change edit";
  if (first.op === "lock") return `Lock ${shots_(overlapping(shots, first.start, first.end))}`;
  if (first.op === "unlock") return `Unlock ${shots_(overlapping(shots, first.start, first.end))}`;
  if (first.op === "set_camera") return "Set camera";
  return "Change edit";
}

export function settingsLabel(patch: EditSettingsPatch): string {
  if (patch.energy !== undefined) return "Change Energy";
  if (patch.ratios !== undefined) return "Change camera mix";
  if (patch.part_overrides !== undefined) return "Change part cut rate";
  return "Change settings";
}

// ---- optimistic ops -----------------------------------------------------------------------------------

/**
 * The view as the engine will most likely answer a batch of ops, drawn until it does. A set_camera
 * shows the new camera at once (its recording and flags arrive with the answer). Edge ops (set_length,
 * move_edge, split, merge_next) snap to the engine's beat grid, so their shots arrive with the answer.
 */
export function applyOpsOptimistic(view: EditView, ops: ShotOp[]): EditView {
  const edit = view.edit;
  if (!edit) return view;
  let next: Edit = edit;
  for (const op of ops) {
    if (op.op === "lock" || op.op === "unlock") {
      const locked = op.op === "lock";
      next = {
        ...next,
        shots: next.shots.map((s) => (s.end > op.start + EPS && s.start < op.end - EPS ? { ...s, locked } : s)),
      };
    } else if (op.op === "set_camera") {
      next = {
        ...next,
        shots: next.shots.map((s) =>
          s.start <= op.t + EPS && op.t < s.end - EPS ? { ...s, camera_id: op.camera_id, locked: true } : s,
        ),
      };
    } else if (op.op === "restore") {
      next = { ...next, shots: op.edit.shots, settings: op.edit.settings, seed: op.edit.seed };
    }
  }
  return { ...view, edit: next, settings: next.settings };
}

/** The view with a settings patch applied to its settings and its edit's (the shots follow with the answer). */
export function applySettingsOptimistic(view: EditView, patch: EditSettingsPatch): EditView {
  const settings = { ...view.settings, ...patch };
  return { ...view, settings, edit: view.edit ? { ...view.edit, settings: { ...view.edit.settings, ...patch } } : null };
}
