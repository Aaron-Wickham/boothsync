/**
 * The vertical monitor and the Framing section with a clip open (spec §5.2–5.3): the window on the on-air
 * tile at the playhead (Fixed from the cut's or camera's framing, Follow from the people seen), the
 * picture's per-tick frame for ProgramFx, and the framing changes: the camera's (useFraming, for every
 * clip) at Whole clip or a section, the cut's own (`set_framing`, which locks it) at a cut.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePlayheadSelect, type PlayheadStore } from "./playhead";
import { api, ApiError } from "../api/client";
import type { DjPick, Framing, PeopleBox, PeopleSamples, PeopleState, Project, Shot, ShotOp } from "../api/types";
import { shotAt } from "./edit";
import { clampX, halfWindow, type PathPoint } from "./framing";
import type { Level } from "./ladder";
import { headsOf, whoAt } from "./pickDj";
import type { FrameFn } from "./useProgramEffects";
import type { FramingHook } from "./useFraming";
import { toRecording } from "./syncMap";
import {
  cutFollowPath, djSeen, downToTile, dragX, framingOf, pathX, peopleAt, pictureHeight, pictureSpan, pictureToTile, shapeWord, stepX, tileToPicture, windowAt,
  type Span, type WindowGeometry,
} from "./verticalWindow";

export const CUT_FRAMING_LABEL = "Frame this cut";
export const CUT_FRAMING_BACK_LABEL = "Back to the camera's framing";
export const NOBODY_TEXT = "The DJ isn't in the picture here";
export const PICK_LABEL = "Pick the DJ";
export const UNPICK_LABEL = "Let BoothSync find the DJ";
/** a new pick this close in time to an earlier one of the same recording takes its place (s) */
const SAME_MOMENT_S = 2;

/** `dj` with a new pick: it replaces one made at the same moment of the same recording. */
export function withPick(dj: DjPick[], p: DjPick): DjPick[] {
  return [...dj.filter((q) => q.rec_id !== p.rec_id || Math.abs(q.t - p.t) > SAME_MOMENT_S), p];
}

/** Someone in the picture, in tile fractions: their box, and what a click on them picks. */
export interface PersonSpot {
  left: number;
  top: number;
  width: number;
  height: number;
  at: { x: number; y: number };
}

interface Source {
  /** a 360 picture: made in the clip's own shape, so its window is always the middle */
  round: boolean;
  recId: string;
  srcW: number;
  srcH: number;
}

/** The file of a recording's chapters holding recording time `recT` (the last one past its end), as the export splits them. */
export function fileAt<M extends { duration_s: number }>(media: M[], recT: number): M | undefined {
  let end = 0;
  for (const m of media) {
    end += m.duration_s;
    if (recT < end) return m;
  }
  return media[media.length - 1];
}

/** The recording a shot shows and the picture size of its file at master time `at` (the export sizes per file); null without one. */
function sourceOf(project: Pick<Project, "cameras" | "sync">, shot: Shot | null, at: number): Source | null {
  if (!shot?.recording_id || !shot.camera_id) return null;
  const rec = project.cameras.find((c) => c.id === shot.camera_id)?.recordings.find((r) => r.id === shot.recording_id);
  if (!rec) return null;
  const sync = project.sync[rec.id];
  const m = fileAt(rec.media, sync ? toRecording(sync, at) : 0);
  return m && m.width > 0 && m.height > 0 ? { round: !!m.sphere, recId: rec.id, srcW: m.width, srcH: m.height } : null;
}

export interface MonitorView {
  /** the clip\'s shape: "9:16" */
  shape: string;
  window: WindowGeometry;
  pic: Span;
  zoom: number;
  /** the DJ as followed, in tile fractions; null while they aren't seen */
  followed: { left: number; top: number; width: number; height: number } | null;
  /** everyone seen here, left to right (while picking the DJ) */
  people: PersonSpot[];
  /** the point of the picture drawn at a point of the tile (fractions); null outside the picture */
  pointAt: (left: number, top: number) => { x: number; y: number } | null;
  /** who a point of the picture can be on: nobody, one person, or the two it could be (while picking the DJ) */
  whoAt: (at: { x: number; y: number }) => PersonSpot[];
  holding: boolean;
  /** what a drag on the picture changes, said before the drag */
  dragNote: string;
  /** the same, short, on the picture while dragging ("frames GOPRO 1 in every clip") */
  dragTip: string;
}

export interface FramingTarget {
  cameraId: string;
  cameraLabel: string;
  /** the camera's recordings, end to end (s): what finding people looks through */
  footageS: number;
  /** the camera's framing, for every clip */
  camera: Framing;
  /** at a cut: its name ("Cut 5") and its own framing (null: the camera's) */
  cut: { name: string; own: Framing | null } | null;
  /** what the target is framed with (the cut's own, else the camera's) */
  framing: Framing;
  people: PeopleState;
  /** Follow is set but there is no people data for this cut's recording to follow with: it is framed Fixed */
  fallback: boolean;
  /** the user said who the DJ is, in this recording */
  picked: boolean;
  /** "This is the DJ" can be asked: following, with the shot on air the one framed and its people read */
  canPick: boolean;
  /** why it is framed Fixed, for this recording: no proxy to look through yet, or (null) not looked through yet */
  noProxy: string | null;
  /** the window on the strip (fractions of the picture's width) */
  strip: { left: number; width: number };
}

/** a framing request that failed, in plain words, with the engine's words under Details */
export interface FramingProblem {
  text: string;
  detail: string | null;
  /** null for a refusal: the same request would be refused again */
  retry: (() => void) | null;
}

export const CHANGE_FAILED = "Couldn't change the framing.";
export const FIND_FAILED = "Couldn't start finding people.";
export const LOAD_FAILED = "Couldn't load the framing.";

export interface VerticalMonitor {
  frame: FrameFn | null;
  /** the clip shows the whole picture: there is nothing to frame */
  whole: boolean;
  /** the last framing request failed (cleared by the next success) */
  problem: FramingProblem | null;
  /**
   * The monitor at a playhead time and the on-air shot's zoom as drawn then (audit U1: the per-frame part, read
   * by the overlay that draws it, never by the screen). null when nothing is on air there.
   */
  monitorAt: (t: number, zoom: number) => MonitorView | null;
  /** what a drag on the picture changes (null while nothing with a picture is on air) */
  dragNote: string | null;
  target: FramingTarget | null;
  /** the cut that is framed: the one picked, else the one on air, else the one at the playhead */
  targetShot: Shot | null;
  /** a drag in progress (drawn at once, sent on release), or null to drop it */
  preview: (x: number | null) => void;
  setX: (x: number) => Promise<boolean>;
  setMode: (mode: Framing["mode"]) => Promise<boolean>;
  step: (dir: -1 | 1) => Promise<boolean>;
  back: () => Promise<boolean>;
  /** picking the DJ in the picture is on */
  picking: boolean;
  setPicking: (on: boolean) => void;
  /** "This is the DJ": the person at x, y of the picture at playhead time t, for every clip of the camera */
  pickDj: (t: number, at: { x: number; y: number }) => Promise<boolean>;
  /** forget the picks of this recording */
  unpickDj: () => Promise<boolean>;
  findPeople: () => Promise<boolean>;
  /** move the picture by `dx` of the tile's width from x (a drag) */
  xAfterDrag: (fromX: number, dx: number) => number;
}

interface Args {
  projectId: string;
  /** a clip is open and the monitor shows the program */
  on: boolean;
  project: Pick<Project, "cameras" | "sync">;
  clip: { start: number; end: number } | null;
  fps: number;
  /** the shot on air at the playhead (null over a slate) */
  shot: Shot | null;
  /** the playhead: read through selectors, so a frame of playback never renders the screen */
  playhead: PlayheadStore;
  clipShots: Shot[];
  level: Level;
  framing: FramingHook;
  applyOps: (ops: ShotOp[], label?: string) => Promise<boolean>;
}

const EPS = 1e-6;
/** a shot's effects as a key, made once per effects list (it was a JSON.stringify per frame) */
const effectKeys = new WeakMap<object, string>();
function effectsKey(s: Shot): string {
  const fx = s.effects as unknown as object;
  let k = effectKeys.get(fx);
  if (k === undefined) {
    k = JSON.stringify(s.effects);
    effectKeys.set(fx, k);
  }
  return k;
}
type Samples = Record<string, PeopleSamples | "missing">;

export function useVerticalMonitor(a: Args): VerticalMonitor {
  const { projectId, on, project, clip, fps, shot, playhead, clipShots, level, framing } = a;
  const cams = framing.framing;
  const size = framing.frame;
  /** nothing is cut off, so there is nothing to frame */
  const whole = size[0] > size[1];

  // ---- people samples, per recording, read when a Follow shot needs them (as the export: each recording that
  // has its own people data is followed, whatever the camera's other recordings have; a 404 frames that one Fixed) ----
  const [samples, setSamples] = useState<Samples>({});
  const asked = useRef(new Set<string>());
  useEffect(() => {
    setSamples({});
    asked.current.clear();
  }, [projectId]);
  const atCut = on && level.kind === "cut" ? shotAt(clipShots, level.t + EPS) : null;
  // the target of the Framing section and of a drag: the cut picked, else the one on air, else the one at
  // the playhead, else (the playhead outside the clip) its first
  const atPlayhead = usePlayheadSelect(playhead, (t) => (on && !atCut && !shot ? (shotAt(clipShots, t + EPS) ?? clipShots[0] ?? null) : null));
  const targetShot = atCut ?? shot ?? atPlayhead;
  const needs = [shot, targetShot].filter((s): s is Shot => !!s && framingOf(s, cams).mode === "follow");
  const needKey = needs.map((s) => s.recording_id).filter(Boolean).join("|");
  // every move of the people state asks again, even back to a state seen before (none -> running -> done)
  const peopleKey = useMemo(() => JSON.stringify(framing.people), [framing.people]);
  // so does a pick of the DJ, once the engine has it: who is followed is worked out there
  const picksKey = useMemo(() => JSON.stringify(Object.entries(cams).map(([id, f]) => [id, f.dj ?? []])), [cams]);
  const dataKey = framing.saving ? null : `${peopleKey}${picksKey}`;
  const gen = useRef({ key: dataKey, n: 0 });
  if (dataKey !== null && gen.current.key !== dataKey) gen.current = { key: dataKey, n: gen.current.n + 1 };
  const peopleGen = gen.current.n;
  useEffect(() => {
    if (!on) return;
    for (const recId of needKey ? needKey.split("|") : []) {
      const key = `${recId}:${peopleGen}`;
      if (asked.current.has(key)) continue;
      asked.current.add(key);
      const old = () => gen.current.n !== peopleGen; // asked again since: that answer is the one to draw
      api.peopleSamples(projectId, recId).then(
        (p) => {
          if (!old()) setSamples((s) => ({ ...s, [recId]: p }));
        },
        (e) => {
          if (old()) return;
          if (e instanceof ApiError && e.status === 404) setSamples((s) => ({ ...s, [recId]: "missing" }));
          else asked.current.delete(key); // a passing failure: asked again on the next change
        },
      );
    }
  }, [on, projectId, needKey, peopleGen]);

  // ---- the window's x for a shot at a time (follow paths cached per cut) ----
  const paths = useRef({ samples, map: new Map<string, PathPoint[]>() });
  if (paths.current.samples !== samples) paths.current = { samples, map: new Map() };
  const [dragging, setDragging] = useState<number | null>(null);
  const [wantsPick, setPicking] = useState(false);

  const peopleFor = useCallback(
    (s: Shot): PeopleSamples | null => {
      const p = s.recording_id ? samples[s.recording_id] : undefined;
      return p && p !== "missing" ? p : null;
    },
    [samples],
  );

  const xAt = useCallback(
    (s: Shot, at: number, src: Source, own: number | null): { x: number; follow: PeopleSamples | null; recT: number } => {
      if (src.round) return { x: 0.5, follow: null, recT: 0 };
      const f = framingOf(s, cams);
      const x = own ?? f.x;
      const sync = project.sync[src.recId];
      // while dragging, the window sits at the dragged x (no path per pointer move); the path follows on release
      const p = f.mode === "follow" && own === null ? peopleFor(s) : null;
      if (!p || !sync || !clip) return { x, follow: null, recT: 0 };
      const key = [s.start, s.end, src.recId, src.srcW, src.srcH, sync.offset_s, sync.nudge_s, sync.drift_ppm, x, effectsKey(s), clip.start, clip.end, fps, size].join("|");
      let path = paths.current.map.get(key);
      if (!path) {
        path = cutFollowPath({ shot: s, clip, fps, sync, people: p, startX: x, srcW: src.srcW, srcH: src.srcH, frame: size });
        if (paths.current.map.size >= 64) paths.current.map.clear();
        paths.current.map.set(key, path);
      }
      const recT = toRecording(sync, at);
      return { x: pathX(path, recT), follow: p, recT };
    },
    [cams, project.sync, peopleFor, clip, fps, size],
  );

  // a drag draws on the shot it changes: the on-air one when it is that cut or that camera's
  const dragsOnAir = !!shot && (atCut ? atCut === shot : !shot.framing);
  const live = useRef({ xAt, dragging, dragsOnAir });
  live.current = { xAt, dragging, dragsOnAir };

  const frame = useMemo<FrameFn | null>(() => {
    if (!on) return null;
    return (s, at, scale) => {
      const src = sourceOf(project, s, at);
      if (!src) return null;
      const own = live.current.dragsOnAir ? live.current.dragging : null;
      const g = windowAt(xAt(s, at, src, own).x, scale, src.srcW, src.srcH, undefined, size);
      return { offset: g.offset, centre: g.centre };
    };
    // dragging is read live but must also re-apply the paused frame
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, project, xAt, dragging, size]);

  // ---- the target of the Framing section and of a drag ----
  const camId = targetShot?.camera_id ?? null;
  const cam = camId ? project.cameras.find((c) => c.id === camId) : null;
  // the target's picture: its file at the playhead, held inside the cut (re-read only when the file changes)
  const srcKey = usePlayheadSelect(playhead, (t) => {
    if (!on) return "";
    const s = sourceOf(project, targetShot, targetShot ? Math.min(Math.max(t, targetShot.start), targetShot.end - EPS) : t);
    return s ? `${s.srcW}|${s.srcH}|${s.round ? 1 : 0}|${s.recId}` : "";
  });
  const targetSrc = useMemo<Source | null>(() => {
    if (!srcKey) return null;
    const [w, h, round, ...rec] = srcKey.split("|");
    return { round: round === "1", recId: rec.join("|"), srcW: Number(w), srcH: Number(h) };
  }, [srcKey]);

  let target: FramingTarget | null = null;
  if (on && targetShot && cam) {
    const f = framingOf(targetShot, cams);
    const x = dragging ?? f.x;
    const people = framing.people[cam.id] ?? "none";
    const recId = targetShot.recording_id;
    const got = recId ? samples[recId] : "missing";
    const bare = !!recId && (framing.noProxy[cam.id] ?? []).includes(recId);
    const half = targetSrc ? Math.min(0.5, halfWindow(targetSrc.srcW, targetSrc.srcH, 1, size)) : 0.5;
    const c = targetSrc ? clampX(x, targetSrc.srcW, targetSrc.srcH, 1, size) : 0.5;
    target = {
      cameraId: cam.id,
      cameraLabel: cam.label,
      footageS: cam.recordings.reduce((sum, r) => sum + r.duration_s, 0),
      camera: cams[cam.id] ?? framingOf(null, {}),
      cut: atCut ? { name: `Cut ${clipShots.indexOf(atCut) + 1}`, own: atCut.framing ?? null } : null,
      framing: { mode: f.mode, x },
      people,
      picked: f.mode === "follow" && (cams[cam.id]?.dj ?? []).some((p) => p.rec_id === recId),
      canPick: f.mode === "follow" && !!shot && shot === targetShot && !!got && got !== "missing",
      // framed Fixed: this recording has no people data (people data still loading draws Fixed for a moment,
      // unsaid once the camera is done)
      fallback: f.mode === "follow" && (got === "missing" || (got === undefined && people !== "done")),
      noProxy: bare
        ? cam.recordings.length > 1
          ? `This part of ${cam.label}'s footage has no preview yet, so the frame stays still.`
          : `${cam.label} has no preview yet, so the frame stays still.`
        : null,
      strip: { left: c - half, width: 2 * half },
    };
  }

  // ---- the monitor at a playhead time (drawn by the overlay, per frame) ----
  const name = cam?.label ?? "this camera";
  const cutName = target?.cut?.name ?? "this cut";
  const follow = !!shot && (target?.framing.mode ?? framingOf(shot, cams).mode) === "follow";
  const hasPicture = on && !!shot && !!sourceOf(project, shot, shot.start);
  const dragNote = !hasPicture
    ? null
    : atCut
      ? `Dragging the picture frames ${cutName} only.`
      : follow
        ? "The window follows the DJ. Drag to set where it waits while they are out of the picture."
        : `Dragging the picture frames ${name} in every clip. Pick a cut first to nudge only that cut.`;
  const dragTip = atCut ? `frames ${cutName} only` : follow ? "sets where it waits for the DJ" : `frames ${name} in every clip`;
  const picking = wantsPick && !!target?.canPick;
  const canPick = !!target?.canPick;
  // picking ends when the cut it was asked on goes, or stops following
  useEffect(() => {
    if (!canPick) setPicking(false);
  }, [canPick]);
  const monitorAt = useCallback(
    (t: number, zoom: number): MonitorView | null => {
      const src = on && shot ? sourceOf(project, shot, t) : null;
      if (!on || !shot || !src) return null;
      const own = dragsOnAir ? dragging : null;
      const r = xAt(shot, t, src, own);
      const g = windowAt(r.x, zoom, src.srcW, src.srcH, undefined, size);
      const pic = pictureSpan(src.srcW, src.srcH);
      let followed: MonitorView["followed"] = null;
      let holding = false;
      let people: PersonSpot[] = [];
      let boxes: PeopleBox[] = [];
      const picH = pictureHeight(src.srcW, src.srcH);
      /** a box of the picture, as drawn in the tile */
      const drawn = (x: number, y: number, w: number, h: number) => {
        const left = pictureToTile(x - w / 2, g, zoom, pic);
        const top = downToTile(y - h / 2, zoom, picH);
        return { left, top, width: pictureToTile(x + w / 2, g, zoom, pic) - left, height: downToTile(y + h / 2, zoom, picH) - top };
      };
      if (r.follow && !whole) {
        const dj = djSeen(r.follow, r.recT);
        holding = dj === null;
        if (dj) followed = drawn(dj[2], dj[3], dj[4], dj[5]);
        if (picking) {
          boxes = peopleAt(r.follow, r.recT).sort((p, q) => p.x - q.x);
          const heads = headsOf(boxes);
          people = boxes.map((b, i) => ({
            ...drawn(b.x, b.y ?? 0.5, b.w, b.h),
            at: heads[i],
          }));
        }
      }
      const pointAt = (left: number, top: number) => tileToPicture(left, top, g, zoom, pic, picH);
      return { shape: shapeWord(size), window: g, pic, zoom, followed, people, pointAt, whoAt: (at) => whoAt(boxes, at).map((i) => people[i]), holding, dragNote: dragNote ?? "", dragTip };
    },
    [on, shot, project, dragsOnAir, dragging, xAt, dragNote, dragTip, picking, size, whole],
  );

  // ---- changes ----
  const live2 = useRef({ atCut, camId, target, targetSrc, applyOps: a.applyOps, framing, sync: project.sync });
  live2.current = { atCut, camId, target, targetSrc, applyOps: a.applyOps, framing, sync: project.sync };

  const [lastAsk, setAsked] = useState<{ kind: "change" | "find"; again: () => Promise<boolean> } | null>(null);
  const err = framing.error;
  let problem: FramingProblem | null = null;
  if (on && err) {
    const passing = err.status === 0 || err.status >= 500; // the engine away or failing: worth another go
    const detail = err.reason || err.detail || err.code || null;
    if (lastAsk?.kind === "find") problem = { text: FIND_FAILED, detail, retry: () => void lastAsk.again() };
    else if (lastAsk?.kind === "change") problem = { text: CHANGE_FAILED, detail, retry: passing ? () => void lastAsk.again() : null };
    else problem = { text: LOAD_FAILED, detail, retry: () => void framing.refetch() };
  }

  const send = useCallback((patch: Partial<Framing> | null): Promise<boolean> => {
    const k = live2.current;
    const [w, h] = k.framing.frame;
    if (!k.target || !k.camId || w > h) return Promise.resolve(false); // all of it shows: a drag means nothing
    if (k.atCut) {
      const framing = patch === null ? null : { ...k.target.framing, ...patch };
      return k.applyOps([{ op: "set_framing", t: k.atCut.start, framing }], patch === null ? CUT_FRAMING_BACK_LABEL : CUT_FRAMING_LABEL);
    }
    if (patch === null) return Promise.resolve(false);
    const camId = k.camId;
    const go = () => k.framing.set(camId, patch);
    setAsked({ kind: "change", again: go });
    return go();
  }, []);

  const preview = useCallback((x: number | null) => setDragging(x), []);
  const setX = useCallback(
    (x: number) => {
      const s = live2.current.targetSrc;
      setDragging(null);
      return send({ x: s ? dragX(x, s.srcW, s.srcH, live2.current.framing.frame) : Math.min(1, Math.max(0, x)) });
    },
    [send],
  );
  const setMode = useCallback((mode: Framing["mode"]) => send({ mode }), [send]);
  const step = useCallback(
    (dir: -1 | 1) => {
      const k = live2.current;
      if (!k.target || !k.targetSrc) return Promise.resolve(false);
      return send({ x: stepX(k.target.framing.x, dir, k.targetSrc.srcW, k.targetSrc.srcH, k.framing.frame) });
    },
    [send],
  );
  const back = useCallback(() => send(null), [send]);
  // who the DJ is belongs to the footage: a pick is the camera's, whatever cut it was made on
  const setDj = useCallback((change: (dj: DjPick[], recId: string) => DjPick[], label: string) => {
    const k = live2.current;
    const recId = k.targetSrc?.recId;
    if (!k.camId || !recId) return Promise.resolve(false);
    const camId = k.camId;
    const go = () => k.framing.set(camId, { dj: change(live2.current.framing.framing[camId]?.dj ?? [], recId) }, label);
    setAsked({ kind: "change", again: go });
    return go();
  }, []);
  const pickDj = useCallback(
    (t: number, at: { x: number; y: number }) => {
      setPicking(false);
      const recId = live2.current.targetSrc?.recId;
      const sync = recId ? live2.current.sync[recId] : undefined;
      if (!sync) return Promise.resolve(false);
      const recT = Math.max(0, toRecording(sync, t));
      return setDj((dj, rec_id) => withPick(dj, { rec_id, t: Math.round(recT * 100) / 100, x: Math.round(at.x * 1e4) / 1e4, y: Math.round(at.y * 1e4) / 1e4 }), PICK_LABEL);
    },
    [setDj],
  );
  const unpickDj = useCallback(() => setDj((dj, recId) => dj.filter((p) => p.rec_id !== recId), UNPICK_LABEL), [setDj]);
  const findPeople = useCallback(() => {
    const k = live2.current;
    if (!k.camId) return Promise.resolve(false);
    const camId = k.camId;
    const go = () => k.framing.findPeople(camId);
    setAsked({ kind: "find", again: go });
    return go();
  }, []);
  const xAfterDrag = useCallback((fromX: number, dx: number) => {
    const k = live2.current;
    const s = k.targetSrc;
    if (!s) return fromX;
    const pic = pictureSpan(s.srcW, s.srcH);
    return dragX(fromX + dx / pic.width, s.srcW, s.srcH, live2.current.framing.frame);
  }, []);

  return { frame, whole, problem, monitorAt, dragNote, target, targetShot, preview, setX, setMode, step, back, picking, setPicking, pickDj, unpickDj, findPeople, xAfterDrag };
}
