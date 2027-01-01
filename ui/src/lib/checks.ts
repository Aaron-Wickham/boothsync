/**
 * Everything the app is unsure about, as one list in time order: the "To check" row on the timeline, its side panel and
 * the count in the app bar all read it. Pure: what each line says and where it is; useChecks does what its buttons say.
 */
import type { AnalysisData, EditView, EffectiveDrop, FlatColour, Project, Shot } from "../api/types";
import { runOf } from "./editSelection";
import { beatPeriod, BEATS_PER_BAR, dropNumber } from "./songMap";
import type { LaneInfo } from "./timeline";
import { cameraName } from "./sphere";

export type Check = { key: string; t: number; end?: number; text: string } & (
  | { kind: "drop"; drop: EffectiveDrop }
  | { kind: "song"; index: number; into: number | null }
  | { kind: "colour"; cameraId: string; ownFile: boolean }
  | { kind: "cut"; shot: Pick<Shot, "start" | "end"> }
  | { kind: "sync"; recId: string }
  | { kind: "zoom"; cameraId: string }
);

/** A song this short with no name is more likely a piece of the one beside it. */
export const SHORT_SONG_S = 30;
/** A cut held longer than this because the beat is unclear is worth a look. */
export const LONG_CUT_S = 5;
/** Two drops nearer than this are most likely one. */
export const TWIN_BARS = 2;
/** A picture enlarged this much past its camera's own pixels looks soft. */
export const SOFT = 1.15;
const EPS = 1e-3;

export interface CheckSources {
  project: Pick<Project, "cameras">;
  /** null: no song map yet, or one that is out of date */
  data: AnalysisData | null;
  /** the full set's edit, never a clip's */
  edit: EditView | null;
  flat: readonly FlatColour[];
  /** cameras whose log is made normal by the user's own colour file */
  ownFiles: ReadonlySet<string>;
  lanes: readonly LaneInfo[];
}

const at = (t: number) => t.toFixed(1);

/** A drop BoothSync found but isn't sure of. One the user added, or made a drop, is their own word. */
export function doubtful(a: AnalysisData, d: EffectiveDrop): boolean {
  if (!d.visible || d.source === "user" || (d.promoted && !d.from_file)) return false;
  if (d.confidence !== "high") return true;
  const near = TWIN_BARS * BEATS_PER_BAR * beatPeriod(a.grid) + EPS;
  return a.drops.some((x) => x !== d && x.visible && Math.abs(x.t - d.t) <= near && (x.source === "user" || x.confirmed || x.t < d.t));
}

function drops(a: AnalysisData): Check[] {
  return a.drops.filter((d) => doubtful(a, d)).map((d) => ({ kind: "drop", key: `drop:${at(d.anchor_t ?? d.t)}`, t: d.t, text: `Drop ${dropNumber(a, d)} may not be a drop`, drop: d }));
}

function songs(a: AnalysisData): Check[] {
  return a.songs.flatMap((s, i) => {
    const long = Math.round(s.end - s.start);
    if (s.name || long >= SHORT_SONG_S) return [];
    const into = a.songs.length < 2 ? null : i > 0 ? i - 1 : 1;
    return [{ kind: "song" as const, key: `song:${at(s.start)}`, t: s.start, end: s.end, text: `Song ${i + 1} has no name and lasts ${long} ${long === 1 ? "second" : "seconds"}`, index: i, into }];
  });
}

/** A camera that goes on into its next file is one cut. A locked cut is as the user wants it. */
function longCuts(shots: Shot[]): Check[] {
  const out: Check[] = [];
  for (let i = 0; i < shots.length; i++) {
    const [, b] = runOf(shots, i);
    const run = shots.slice(i, b + 1);
    const start = shots[i].start;
    const end = shots[b].end;
    i = b;
    if (end - start <= LONG_CUT_S || run.some((s) => s.locked) || !run.some((s) => s.flags.includes("held_unsure"))) continue;
    out.push({ kind: "cut", key: `cut:${at(start)}`, t: start, end, text: "Long cut: the beat is unclear here", shot: { start, end } });
  }
  return out;
}

/** One line a camera, at the first cut that enlarges it too far. Keep the picture sharp holds every zoom back by itself. */
function softZooms(edit: EditView, shots: Shot[], name: (id: string) => string): Check[] {
  if (edit.effects.keep_sharp !== false || !edit.motion) return [];
  return edit.motion.cameras.flatMap((c) => {
    if (c.sharp_zoom_pct === null) return [];
    const most = (1 + Math.max(0, c.sharp_zoom_pct) / 100) * SOFT;
    const shot = shots.find((s) => s.camera_id === c.id && s.effects.some((e) => Math.max(e.scale_from ?? 1, e.scale_to ?? 1) > most + EPS));
    return shot ? [{ kind: "zoom" as const, key: `zoom:${c.id}`, t: shot.start, text: `${name(c.id)} is zoomed in too far and looks soft`, cameraId: c.id }] : [];
  });
}

/** A file that has no place on the music: where its camera's file before it ends, else where the music starts. */
function unsynced(lanes: readonly LaneInfo[], from: number): Check[] {
  return lanes.filter((l) => !l.camera.angle_of).flatMap((l) =>
    l.unsynced.flatMap((r) => {
      const status = l.unsyncedStatus[r.id];
      if (status !== "manual_required" && status !== "failed") return []; // one still syncing isn't a problem yet
      const before = l.camera.recordings.slice(0, l.camera.recordings.indexOf(r)).findLast((x) => l.blocks.some((b) => b.recId === x.id));
      const end = before && Math.max(...l.blocks.filter((b) => b.recId === before.id).map((b) => b.end));
      return [{ kind: "sync" as const, key: `sync:${r.id}`, t: end ?? from, text: `${cameraName(l.camera)} is not synced${end === undefined ? "" : " from here"}`, recId: r.id }];
    }),
  );
}

export function findChecks({ project, data, edit, flat, ownFiles, lanes }: CheckSources): Check[] {
  const name = (id: string) => project.cameras.find((c) => c.id === id)?.label ?? "A camera";
  const here = new Set(project.cameras.map((c) => c.id));
  // an event's set has its neighbours' minutes around it: what is there isn't the set's to check
  const own = data?.zero_s != null ? data.music_span : null;
  const mine = <T extends { start: number; end: number }>(xs: readonly T[]) => (own ? xs.filter((x) => x.end > own[0] && x.start < own[1]) : [...xs]);
  const shots = mine(edit?.edit?.shots ?? []);
  const out: Check[] = [
    ...(data ? [...drops(data), ...songs(data)] : []),
    ...flat.filter((f) => here.has(f.camera_id)).map((f): Check => ({ kind: "colour", key: `colour:${f.camera_id}:${f.color}`, t: f.t, text: `${name(f.camera_id)} loses detail in strong ${f.color} light`, cameraId: f.camera_id, ownFile: ownFiles.has(f.camera_id) })),
    ...longCuts(shots),
    ...(edit ? softZooms(edit, shots, name) : []),
    ...unsynced(lanes, data?.grid_stats?.music_start ?? 0),
  ];
  // one that began with the neighbour shows where the set starts
  return (own ? out.map((c) => ({ ...c, t: Math.min(own[1], Math.max(own[0], c.t)) })) : out).sort((x, y) => x.t - y.t);
}

/** Went through already: a drop by its yes, everything else by "It's fine". */
export const isChecked = (c: Check, fine: ReadonlySet<string>) => (c.kind === "drop" ? c.drop.confirmed : fine.has(c.key));

export interface CheckFlag {
  x: number;
  items: Check[];
}
/** Flags nearer than this (px) are one, with how many it stands for. */
export const FLAG_GAP = 20;
const FLAG_IN = 10;

/** Where the flags stand in a view `widthPx` wide, whole at both its ends. */
export function placeFlags(items: readonly Check[], view: { start: number; end: number }, widthPx: number): CheckFlag[] {
  const out: CheckFlag[] = [];
  if (widthPx <= 0 || view.end <= view.start) return out;
  for (const c of items) {
    if (c.t < view.start || c.t > view.end) continue;
    const x = Math.max(FLAG_IN, Math.min(widthPx - FLAG_IN, ((c.t - view.start) / (view.end - view.start)) * widthPx));
    const last = out.at(-1);
    if (last && x - last.x < FLAG_GAP) last.items.push(c);
    else out.push({ x, items: [c] });
  }
  return out;
}

/** The one after `key` once it is answered; the last one's is the one before it. */
export function afterAnswer(open: readonly Check[], key: string): Check | null {
  const i = open.findIndex((c) => c.key === key);
  return i < 0 ? null : (open[i + 1] ?? open[i - 1] ?? null);
}
