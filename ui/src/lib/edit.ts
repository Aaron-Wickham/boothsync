/**
 * The generated edit: pure helpers over the engine's shots (types in ../api/types, state in
 * ./useEdit). Shot geometry reuses the coverage block geometry.
 */
import type { AnalysisData, Camera, Edit, EditSettings, EditSettingsPatch, EditView, PartKind, Shot, ShotOp } from "../api/types";
import { runOf } from "./editSelection";
import { cutCount, cutNumber, kindName, sectionName } from "./ladder";
import { songName } from "./songMap";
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
const cuts_ = (n: number) => `${n} cut${n === 1 ? "" : "s"}`;
export const overlapping = (shots: Shot[], start: number, end: number): number =>
  cutCount(shots.filter((s) => s.end > start + EPS && s.start < end - EPS));

export const GENERATE_LABEL = "Make cuts";
export const REROLL_ALL_LABEL = "Re-cut all";
export const EFFECTS_LABEL = "Change motion";
export const UPDATE_LABEL = "Update cuts";
/** a clip's edit: set_span */
export const SPAN_LABEL = "Change the clip's length";
export const rerollLabel = (n: number) => `Re-cut ${cuts_(n)}`;

export function opsLabel(ops: ShotOp[], shots: Shot[]): string {
  const first = ops[0];
  if (!first) return "Change the cuts";
  if (first.op === "lock") return `Lock ${cuts_(overlapping(shots, first.start, first.end))}`;
  if (first.op === "unlock") return `Unlock ${cuts_(overlapping(shots, first.start, first.end))}`;
  if (first.op === "set_camera") return "Set camera";
  if (first.op === "set_motion") {
    if (ops.length > 1) return `Change Motion for ${ops.length} cuts`;
    const at = shotAt(shots, first.t);
    return at ? `Change Motion for Cut ${cutNumber(shots, shots.indexOf(at))}` : "Change a cut's Motion";
  }
  if (first.op === "move_edge") return "Move a cut";
  if (first.op === "set_span") return SPAN_LABEL;
  if (first.op === "set_framing") {
    const at = shotAt(shots, first.t);
    return at ? `Change Cut ${cutNumber(shots, shots.indexOf(at))}'s framing` : "Change a cut's framing";
  }
  if (first.op === "set_aim") {
    const at = shotAt(shots, first.t);
    return at && !first.all ? `Aim Cut ${cutNumber(shots, shots.indexOf(at))}` : "Aim the cuts";
  }
  if (first.op === "set_length" || first.op === "split" || first.op === "merge_next") {
    const at = shotAt(shots, first.t);
    const cut = at ? `Cut ${cutNumber(shots, shots.indexOf(at))}` : null;
    if (first.op === "set_length") return cut ? `Change ${cut} length` : "Change a cut's length";
    if (first.op === "split") return cut ? `Split ${cut}` : "Split a cut";
    return cut ? `Merge ${cut} with next` : "Merge a cut with next";
  }
  return "Change the cuts";
}

/** What a patch is changed against, to name the kind, song or section it touches. */
export interface SettingsContext {
  settings: EditSettings;
  data: Pick<AnalysisData, "songs" | "parts" | "drops">;
}

type Keyed = { t: number; rate?: number | null; ratios?: Record<string, number> | null };
const inside = <T extends { start: number; end: number }>(items: T[], t: number) => items.find((x) => t >= x.start - EPS && t < x.end - EPS);
/** The items whose overrides differ between two lists (an override belongs to the item containing its t). */
function changed<T extends { id: string; start: number; end: number }>(items: T[], a: Keyed[], b: Keyed[]): T[] {
  const of = (list: Keyed[], x: T) => JSON.stringify(list.filter((o) => inside(items, o.t) === x).map((o) => [o.rate ?? null, o.ratios ?? null]));
  return items.filter((x) => of(a, x) !== of(b, x));
}

/**
 * The undo label of a settings patch, broadest change first: "Change Energy", "Change camera mix",
 * "Change all drops", "Change Song 2", "Change 3 sections". Without `ctx` kind, song and section
 * changes get a plain label.
 */
export function settingsLabel(patch: EditSettingsPatch, ctx?: SettingsContext): string {
  if (patch.energy !== undefined) return "Change Energy";
  if (patch.plan !== undefined) return "Change shot plan";
  if (patch.ratios !== undefined) return "Change camera mix";
  if (patch.kind_overrides !== undefined) {
    if (!ctx) return "Change section types";
    const before = ctx.settings.kind_overrides;
    const after = patch.kind_overrides;
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])] as PartKind[];
    const diff = keys.filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null));
    if (diff.length === 1) return `Change ${kindName(diff[0]).toLowerCase()}`;
    if (diff.length > 1) return `Change ${diff.length} section types`;
  }
  if (patch.song_overrides !== undefined) {
    if (!ctx) return "Change songs";
    const diff = changed(ctx.data.songs, ctx.settings.song_overrides, patch.song_overrides);
    if (diff.length === 1) return `Change ${songName(diff[0], ctx.data.songs.indexOf(diff[0]))}`;
    if (diff.length > 1) return `Change ${diff.length} songs`;
  }
  if (patch.part_overrides !== undefined) {
    if (!ctx) return "Change section cut rate";
    const diff = changed(ctx.data.parts, ctx.settings.part_overrides, patch.part_overrides);
    if (diff.length === 1) return `Change ${sectionName(diff[0], ctx.data, true)}`;
    if (diff.length > 1) return `Change ${diff.length} sections`;
    return "Change section cut rate";
  }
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
    } else if (op.op === "set_motion") {
      next = { ...next, shots: next.shots.map((s) => (s.start <= op.t + EPS && op.t < s.end - EPS ? { ...s, motion: op.motion, locked: op.motion == null ? s.locked : true } : s)) };
    } else if (op.op === "set_framing") {
      next = { ...next, shots: next.shots.map((s) => (s.start <= op.t + EPS && op.t < s.end - EPS ? { ...s, framing: op.framing, locked: op.framing == null ? s.locked : true } : s)) };
    } else if (op.op === "set_aim") {
      const at = next.shots.findIndex((s) => s.start <= op.t + EPS && op.t < s.end - EPS);
      if (at < 0) continue;
      const cam = next.shots[at].camera_id;
      const [a, b] = runOf(next.shots, at);
      next = { ...next, shots: next.shots.map((s, i) => ((op.all ? s.camera_id === cam && s.hold == null : a <= i && i <= b) ? { ...s, aim: op.aim, locked: op.aim ? true : s.locked } : s)) };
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
