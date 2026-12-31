/**
 * Aiming the cuts of a 360 angle, on the picture and in the panel: one cut, or every cut of the angle in an open clip.
 * What changes is on screen at once; it is saved when the hand lets go, or when keys and the wheel rest.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Aim, Camera, DjPick, Project, Recording, Shot, SphereView } from "../api/types";
import { aimAt, angleAim, cutSpan, placeIn, draftCovers, followed, followsIn, looksOf, sameAim, through, tidy, viewIn, withView, type AimDraft, type FollowStatus, type MoveEnd } from "./aim";
import { pickDj, unpickDj } from "./djPick";
import { describeError } from "./errors";
import type { Looks } from "./liveColour";
import type { PlayheadStore } from "./playhead";
import type { SettingSteps } from "./settingSteps";
import { is360, withWidth, type Width } from "./sphere";
import { toRecording } from "./syncMap";
import type { EditActions } from "./useEditActions";
import { useFollows } from "./useFollows";

/** Keys and the wheel save once they rest, as one step of Undo. */
const REST_MS = 400;
const EPS = 1e-6;

interface Args {
  projectId: string;
  project: Pick<Project, "cameras" | "sync">;
  /** the cuts on screen, the set's or an open clip's */
  shots: Shot[];
  /** which edit they are of: the open clip's id, "" for the set */
  edit: string;
  /** the program is on screen; without it each angle shows by itself */
  program: boolean;
  /** the picture's shape: 16:9, or the open clip's */
  aspect: number;
  playhead: PlayheadStore;
  /** a frame, s */
  frame: number;
  actions: Pick<EditActions, "setAim" | "blocked" | "opFail" | "saveFail">;
  seekTo: (t: number) => void;
  pause: () => void;
  /** a cut was taken in hand on the picture: the panel shows it */
  onPick: (shot: Shot) => void;
  /** who the DJ is is a setting of the camera's, undone with the others */
  save: SettingSteps["save"];
}

/** What the panel shows of a 360 cut (or of every cut of its angle). */
export interface CutAim {
  shot: Shot;
  camera: Camera;
  all: boolean;
  /** its own; null: as its angle does */
  own: Aim | null;
  /** the angle's cuts here aren't all aimed alike */
  mixed: boolean;
  /** what shows: its own, or the angle's */
  aim: Aim;
  end: MoveEnd;
  /** how looking for the DJ goes; null when it doesn't follow them */
  follow: FollowStatus | null;
  /** who the DJ is, where the user said so */
  picks: DjPick[];
  /** the next click on the picture says who the DJ is */
  picking: boolean;
  /** why that couldn't be kept */
  pickFail: string | null;
}

export interface CutAiming {
  /** where a recording looks in the program */
  looks: (camera: Camera, recording: Recording) => Looks | null;
  /** null for a cut that isn't a 360 camera's */
  of: (shot: Shot | null, all: boolean) => CutAim | null;
  setOwn: (a: CutAim, own: boolean) => void;
  setMode: (a: CutAim, mode: Aim["mode"]) => void;
  setEnd: (a: CutAim, end: MoveEnd) => void;
  setWidth: (a: CutAim, width: Width) => void;
  again: (a: CutAim) => void;
  grab: (a: CutAim, pick?: boolean) => SphereView | null;
  show: (view: SphereView) => void;
  commit: () => void;
  cancel: () => void;
  step: (a: CutAim, to: (v: SphereView) => SphereView) => void;
  setPicking: (a: CutAim, on: boolean) => void;
  /** the DJ is here in the picture (0 to 1 across and down) */
  pickAt: (a: CutAim, at: { x: number; y: number }) => void;
  unpick: (a: CutAim) => void;
}

interface Hand {
  a: CutAim;
  aim: Aim;
  /** the recording's time on screen */
  t: number;
  edit: string;
}

/** The keys that go on aiming; any other, or a click, is about something else. */
const AIMS = /^(Arrow|[+=_-]$|Shift$)/;

export function useCutAim(args: Args): CutAiming {
  const { projectId, project, shots, program, aspect, playhead } = args;
  const { paths, again: askAgain, refresh } = useFollows(projectId, useMemo(() => followsIn(project.cameras, shots), [project.cameras, shots]));
  const [draft, setDraftState] = useState<(AimDraft & { sent?: boolean }) | null>(null);
  const [picked, setPicked] = useState<{ t: number; end: MoveEnd } | null>(null);
  /** the start of the cut the DJ is picked on */
  const [who, setWho] = useState<{ t: number; on: boolean; fail: string | null } | null>(null);
  const live = useRef({ ...args, paths, draft, picked, who });
  live.current = { ...args, paths, draft: live.current.draft, picked: live.current.picked, who };
  const setDraft = useCallback((d: (AimDraft & { sent?: boolean }) | null) => {
    live.current.draft = d;
    setDraftState(d);
  }, []);
  const setPick = useCallback((p: { t: number; end: MoveEnd }) => {
    live.current.picked = p;
    setPicked(p);
  }, []);
  const hand = useRef<Hand | null>(null);
  const rest = useRef(0);

  // the cuts came back with it, or without: either way they say it now
  const { opFail, saveFail } = args.actions;
  useEffect(() => {
    if (live.current.draft?.sent) setDraft(null);
  }, [shots, opFail, saveFail, setDraft]);

  const looks = useMemo(() => {
    const made = new Map<string, Looks | null>();
    return (camera: Camera, recording: Recording) => {
      if (!made.has(recording.id)) made.set(recording.id, looksOf({ sync: project.sync, shots: program ? shots : [], paths, aspect, clock: playhead.get, draft }, camera, recording));
      return made.get(recording.id)!;
    };
  }, [project.sync, shots, program, paths, aspect, playhead, draft]);

  const read = useCallback((shot: Shot | null, all: boolean): CutAim | null => {
    const l = live.current;
    const camera = shot && l.project.cameras.find((c) => c.id === shot.camera_id);
    if (!shot || !camera || !is360(camera) || !shot.recording_id || shot.hold != null) return null;
    const aimOf = (s: Shot) => (l.draft && draftCovers(l.shots, l.draft, s) ? l.draft.aim : (s.aim ?? null));
    const own = aimOf(shot);
    const mixed = all && l.shots.some((s) => s.camera_id === camera.id && s.hold == null && !sameAim(aimOf(s), own));
    const aim = own ?? angleAim(camera);
    const end = l.picked && Math.abs(l.picked.t - cutSpan(l.shots, shot).start) < EPS ? l.picked.end : "start";
    const got = aim.mode === "follow" ? l.paths(shot.recording_id, aim.view) : null;
    const asked = l.who && Math.abs(l.who.t - shot.start) < EPS ? l.who : null;
    return { shot, camera, all, own, mixed, aim, end, follow: got?.status ?? null, picks: got?.picks ?? [], picking: !!asked?.on && !!got?.path, pickFail: asked?.fail ?? null };
  }, []);
  // a new one whenever what it reads changes, for those who keep what they made of it
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const of = useCallback<CutAiming["of"]>((shot, all) => read(shot, all), [read, shots, project.cameras, paths, draft, picked, who]);

  /** the recording's time at the playhead, held inside the cut */
  const timeIn = useCallback((shot: Shot) => {
    const l = live.current;
    const span = cutSpan(l.shots, shot);
    const sync = l.project.sync[shot.recording_id!];
    const at = (x: number) => (sync ? toRecording(sync, x) : 0);
    return { t: at(Math.min(Math.max(l.playhead.get(), span.start), span.end)), t0: at(span.start), t1: at(span.end), span };
  }, []);
  /** the playhead goes where the change can be seen */
  const stand = useCallback((shot: Shot, end?: MoveEnd) => {
    const l = live.current;
    const { span } = timeIn(shot);
    const now = l.playhead.get();
    const last = Math.max(span.start, span.end - 1.5 * l.frame);
    if (end) l.seekTo(end === "end" ? last : span.start);
    else if (now < span.start - EPS || now >= span.end - EPS) l.seekTo(span.start);
  }, [timeIn]);

  const save = useCallback((shot: Shot, all: boolean, aim: Aim | null) => {
    const l = live.current;
    const now = l.shots.find((s) => Math.abs(s.start - shot.start) < EPS) ?? shot;
    const same = all ? l.shots.every((s) => s.camera_id !== now.camera_id || s.hold != null || sameAim(s.aim, aim)) : sameAim(now.aim, aim);
    if (l.actions.blocked || same) return setDraft(null);
    setDraft({ shot: now, all, aim, sent: true });
    l.actions.setAim(now, aim, all);
  }, [setDraft]);

  const commit = useCallback(() => {
    window.clearTimeout(rest.current);
    rest.current = 0;
    const h = hand.current;
    hand.current = null;
    if (!h) return;
    if (!live.current.draft || live.current.draft.sent) return; // taken in hand, not moved
    if (h.edit !== live.current.edit) return setDraft(null); // never into another edit
    save(h.a.shot, h.a.all, h.aim);
  }, [save, setDraft]);
  const cancel = useCallback(() => {
    hand.current = null;
    if (!live.current.draft?.sent) setDraft(null);
  }, [setDraft]);
  const seen = (h: Hand): SphereView => {
    const v = viewIn(h.aim, h.a.end);
    const path = h.aim.mode === "follow" ? live.current.paths(h.a.shot.recording_id!, v).path : null;
    return path ? followed(path, v, h.t) : v;
  };
  const grab = useCallback<CutAiming["grab"]>((was, pick = false) => {
    if (rest.current) commit();
    const l = live.current;
    const a = read(was.shot, was.all);
    if (!a || l.actions.blocked) return null;
    l.pause();
    if (pick) l.onPick(a.shot);
    hand.current = { a, aim: a.aim, t: timeIn(a.shot).t, edit: l.edit };
    stand(a.shot, a.aim.mode === "move" ? a.end : undefined);
    return seen(hand.current);
  }, [commit, read, stand, timeIn]);
  const show = useCallback((view: SphereView) => {
    const h = hand.current;
    if (!h) return;
    const from = viewIn(h.aim, h.a.end);
    const path = h.aim.mode === "follow" ? live.current.paths(h.a.shot.recording_id!, from).path : null;
    const to = through(path, from, h.t, () => view);
    h.aim = withView(h.aim, h.a.end, to);
    setDraft({ shot: h.a.shot, all: h.a.all, aim: h.aim, shows: path ? followed(path, to, h.t) : to });
  }, [setDraft]);
  const step = useCallback<CutAiming["step"]>((a, to) => {
    if (!rest.current && !grab(a, true)) return;
    const h = hand.current;
    if (!h) return;
    show(to(seen(h)));
    window.clearTimeout(rest.current);
    rest.current = window.setTimeout(commit, REST_MS);
  }, [grab, show, commit]);
  // a step still resting when the screen or the clip goes is saved, not lost
  useEffect(() => () => void (rest.current && commit()), [commit, projectId]);
  // and before whatever is pressed next, which may close the clip
  useEffect(() => {
    const now = (e: Event) => void (rest.current && !(e instanceof KeyboardEvent && AIMS.test(e.key)) && commit());
    window.addEventListener("pointerdown", now, true);
    window.addEventListener("keydown", now, true);
    return () => {
      window.removeEventListener("pointerdown", now, true);
      window.removeEventListener("keydown", now, true);
    };
  }, [commit]);

  /** what is on screen of a cut now */
  const viewNow = useCallback((a: CutAim): SphereView => {
    const { t, t0, t1 } = timeIn(a.shot);
    const path = a.aim.mode === "follow" ? live.current.paths(a.shot.recording_id!, a.aim.view).path : null;
    return tidy(aimAt(a.aim, path, t, t0, t1));
  }, [timeIn]);
  const change = useCallback((was: CutAim, make: (a: CutAim) => Aim | null, end?: MoveEnd) => {
    if (rest.current) commit();
    const a = read(was.shot, was.all);
    if (!a || live.current.actions.blocked) return;
    const aim = make(a);
    if (end) {
      live.current.pause();
      setPick({ t: cutSpan(live.current.shots, a.shot).start, end });
    }
    save(a.shot, a.all, aim);
    stand(a.shot, end);
  }, [commit, read, save, setPick, stand]);

  const setPicking = useCallback<CutAiming["setPicking"]>((a, on) => {
    if (rest.current) commit();
    if (on) {
      live.current.pause();
      stand(a.shot);
    }
    setWho({ t: a.shot.start, on, fail: null });
  }, [commit, stand]);
  const say = useCallback((a: CutAim, done: Promise<void>) => {
    const t = a.shot.start;
    setWho({ t, on: false, fail: null });
    done.catch((e) => setWho({ t, on: false, fail: describeError(e, "Couldn't save who the DJ is. Try again.") }));
  }, []);
  const recOf = (a: CutAim) => a.camera.recordings.find((r) => r.id === a.shot.recording_id);
  const pickAt = useCallback<CutAiming["pickAt"]>((a, at) => {
    const l = live.current;
    const rec = recOf(a);
    if (rec) say(a, pickDj(l.projectId, a.camera, rec, timeIn(a.shot).t, placeIn(viewNow(a), l.aspect, at.x, at.y), l.save, refresh));
  }, [refresh, say, timeIn, viewNow]);
  const unpick = useCallback<CutAiming["unpick"]>((a) => say(a, unpickDj(live.current.projectId, a.camera, a.picks, live.current.save, refresh)), [refresh, say]);

  return useMemo<CutAiming>(
    () => ({
      looks,
      of,
      grab,
      show,
      commit,
      cancel,
      step,
      setPicking,
      pickAt,
      unpick,
      setOwn: (a, own) => change(a, () => (own ? angleAim(a.camera) : null)),
      setMode: (a, mode) => {
        if (a.own?.mode === mode && !a.mixed) return;
        // a move starts where it looks now, and its end is the one to aim
        if (mode === "move") change(a, (b) => ({ mode, view: viewNow(b), end: viewNow(b) }), "end");
        else change(a, (b) => ({ mode, view: b.aim.mode === "follow" && mode === "hold" ? viewNow(b) : viewIn(b.aim, b.end) }));
      },
      setEnd: (a, end) => {
        live.current.pause();
        setPick({ t: cutSpan(live.current.shots, a.shot).start, end });
        stand(a.shot, end);
      },
      setWidth: (a, width) => change(a, (b) => withView(b.aim, b.end, withWidth(viewIn(b.aim, b.end), width))),
      again: (a) => askAgain({ recId: a.shot.recording_id!, view: a.aim.view }),
    }),
    [looks, of, grab, show, commit, cancel, step, setPicking, pickAt, unpick, change, viewNow, setPick, stand, askAgain],
  );
}
