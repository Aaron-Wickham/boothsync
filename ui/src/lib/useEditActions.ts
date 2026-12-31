import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "../api/client";
import type { Aim, AnalysisData, EditRange, EditSettings, EditSettingsPatch, EditView, EffectSetting, EffectSettings, EffectSettingsPatch, MotionPreset, PartKind, PartRate, Project, Shot, ShotOp, ShotPlan } from "../api/types";
import { energyPatch, kindPatch, rangePatch, setMixPatch, songPatch, type KindChange, type SectionChange, type SongChange } from "./cutsEdit";
import { settingsLabel } from "./edit";
import { plainDetail } from "./errors";
import { cutLabel, kindName, sectionName } from "./ladder";
import { cutMotionOp, kindMotionChange, partsMotionChange, setMotionChange, songMotionChange, type MotionChange } from "./motionEdit";
import { presetName } from "./motionPresets";
import { songName } from "./songMap";
import { clockWords, clampTyped, generateBlock, plural, withPartOverride, planWord, type AnalysisBrief, type Energy } from "./editPanel";
import type { Built, EditHook, GenerateOptions } from "./useEdit";

export const ENGINE_WAIT = "Reconnecting…";
export const ALL_LOCKED = "Every cut is locked. Unlock some to re-cut.";
export const NO_SELECTION_SAY = "Select cuts to re-cut, or use Re-cut all.";

const EPS = 1e-6;
export const shotsIn = (shots: Shot[], r: EditRange): Shot[] => shots.filter((s) => s.end > r.start + EPS && s.start < r.end - EPS);

/** A shot op the engine can refuse with a plain reason; the control that sent it shows the reason. */
export type CutOp = "set_length" | "move_edge" | "split" | "merge_next" | "set_motion" | "set_aim";
type Data = Pick<AnalysisData, "songs" | "parts" | "drops">;
/** what a Motion change is made from */
type MotionNow = { fx: EffectSettings; d: Data; e: EditView["edit"] };
const NO_DATA: Data = { songs: [], parts: [], drops: [] };
/** where every cut starts and ends */
const edgesOf = (v: EditView | null) => JSON.stringify(v?.edit?.shots.map((s) => [s.start, s.end]));
/** a time inside the shot (its start is also the previous shot's end) */
const mid = (shot: Shot) => (shot.start + shot.end) / 2;

/** What the panel, the inspectors, the menus and the keys all call. Every verb says what happened in the live region. */
export interface EditActions {
  /** edit verbs are refused, and why: the engine is not reachable, or the engine says the edit is blocked (no analysis, nothing synced) */
  blocked: string | null;
  /** a request is in flight, and what it is called */
  busy: "Saving…" | "Updating…" | null;
  /** Generate edit (the first one) is running */
  generating: boolean;
  /** something was changed in this session (the save state then reads Saved) */
  changed: boolean;
  /** a generate / re-cut / update that failed (the last edit is unchanged) */
  genFail: { detail: string } | null;
  /** a "Not saved" reason for any other failed request: null, or the words after "Not saved." */
  saveFail: string | null;
  /** "Change them too" half saved: the Motion settings took, but this many cuts kept their own (null: not that) */
  motionPartial: number | null;
  generate: () => void;
  updateEdit: () => void;
  rerollAll: () => void;
  rerollRange: (r: EditRange) => void;
  retryGenerate: () => void;
  /** lock, or unlock when everything in the range is locked */
  toggleLock: (r: EditRange) => void;
  /** ⇧L: like toggleLock, but unlocking a fully locked run of more than one shot asks first (Ruling 19) */
  toggleLockKey: (r: EditRange) => void;
  /** the project the actions act on now (a pending commit of another project is dropped) */
  projectId: () => string;
  /** Try again beside "Not saved.": reads the edit again, then sends what failed once more */
  retrySave: () => void;
  lock: (r: EditRange) => void;
  unlock: (r: EditRange) => void;
  setCamera: (shot: Shot, cameraId: string) => void;
  /** open the "Unlock all cuts?" dialog for a range */
  askUnlock: (r: EditRange) => void;
  unlockAsk: { range: EditRange; k: number; all: boolean } | null;
  confirmUnlock: () => void;
  cancelUnlock: () => void;
  /** `cover`: "Change them too" (also clears what the change would not reach); one request, one undo step */
  setEnergy: (e: Energy, cover?: boolean) => void;
  /** the shot plan for the whole set (or clip) */
  setPlan: (p: ShotPlan) => void;
  setRatios: (r: Record<string, number>, cover?: boolean) => void;
  /** a kind's cut rate, build ramp or camera mix ("All drops") */
  setKind: (kind: PartKind, change: KindChange, cover?: boolean) => void;
  /** a song's cut rate or camera mix */
  setSong: (songId: string, change: SongChange, cover?: boolean) => void;
  /** written to every section the range covers (a section is a range of one) */
  setRange: (range: EditRange, change: SectionChange) => void;
  /** re-cut several ranges as one step ("Re-cut all drops") */
  rerollMany: (ranges: EditRange[], label: string) => void;
  /** shot ops: each locks the cuts it touches */
  setLength: (shot: Shot, beats: number) => void;
  moveEdge: (t: number, to: number) => void;
  split: (shot: Shot, t: number) => void;
  mergeNext: (shot: Shot) => void;
  /** where a 360 angle looks in this cut (null: as the angle does); `all`: in every cut of it in this edit */
  setAim: (shot: Shot, aim: Aim | null, all?: boolean) => void;
  /** the last shot op the engine refused and its reason (cleared by the next action) */
  opFail: { op: CutOp; reason: string } | null;
  /** counts the shot ops the engine took (length, move, split, merge): the selection follows the cut after one */
  opTick: number;
  /** a cut op (length, split, merge, a moved edge) is on its way: where the edges end up is not known yet */
  opOut: () => boolean;
  /** starts of the cuts changed by hand this session (length, split, merge, a moved edge, a camera): "Locked: set by hand" */
  handCuts: number[];
  /** a part's cut rate and / or camera mix override (null clears it): part_overrides, keyed by a time inside the part */
  setPart: (part: EditRange, change: { rate?: PartRate | null; ratios?: Record<string, number> | null }) => void;
  /** the last request was a Motion change: the Motion panel shows its save state, the panel foot does not */
  fxSave: boolean;
  /**
   * Motion, the Motion step's ladder. `cover`: "Change them too" (also clears the more specific Motion
   * beneath, cuts included); settings and cut clears go as one undo step. A null setting is ↺ Reset.
   * `what`: the one number that changed, in words ("Shake 40%"), said in place of the preset's name.
   */
  motionSet: (setting: EffectSetting, cover?: boolean, what?: string) => void;
  motionKind: (kind: PartKind, setting: EffectSetting | null, cover?: boolean, what?: string) => void;
  motionSong: (songId: string, setting: EffectSetting | null, cover?: boolean, what?: string) => void;
  /** each section its own override (a range keeps each section's strength when switched on or off) */
  motionSections: (parts: EditRange[], setting: (part: EditRange) => EffectSetting | null, cover?: boolean, what?: string) => void;
  /** cuts' own Motion (null: back to what the settings say); the engine locks them */
  motionCuts: (shots: Shot[], setting: (shot: Shot) => EffectSetting | null, what?: string) => void;
  /** a preset for the whole set or clip; `cover`: every song, section type, section and cut follows it */
  motionPreset: (preset: MotionPreset, cover?: boolean) => void;
  /** every song, section type, section and cut follows the whole set (or clip) again */
  motionClear: () => void;
  say: (text: string) => void;
  /** a cut feature of the whole set or clip (hero drops, strobe, pace, camera rules): the cut is made again, one undo step */
  setCutFeature: (patch: EditSettingsPatch, ok: string, label: string) => void;
  /** a Motion style (aim, pans, snap, pulse, into the drop): the cut is untouched, one undo step */
  setMotionStyle: (patch: EffectSettingsPatch, ok: string, label: string) => void;
  /** keep one of Shuffle's choices for the range (as the engine widened it), one undo step */
  keepShuffle: (range: EditRange, seed: number, n: number) => void;
}

interface Args {
  edit: EditHook;
  /** the clip whose edit it is, when it is one: what is held here (a failure, the cuts set by hand) goes when another opens */
  clipId?: string | null;
  project: Pick<Project, "cameras" | "id">;
  shots: Shot[];
  engineLost: boolean;
  /** the music analysis, for the reason when the engine says the edit is blocked */
  analysis: AnalysisBrief;
  speak: (text: string) => void;
  /** the song map (kind, song and section changes are named and written against it) */
  data?: Data | null;
}

/** "Change them too" half saved: the settings took, the cuts' clears failed */
export const motionPartialText = (n: number) => `Motion changed, but ${n === 1 ? "1 cut kept its own" : `${n} cuts kept their own`}. Try again.`;
/** The engine gave no reason of its own: said aloud after "Not saved.", and a Try again button on screen. */
export const SAVE_AGAIN = "Try again.";
const reasonOf = (e: ApiError | null) => (!e || e.status === 0 ? SAVE_AGAIN : (plainDetail(e) ?? SAVE_AGAIN));

/** The edit verbs: each runs one request on useEdit, then (once the new view has been drawn) announces the result. */
export function useEditActions({ edit, clipId = null, project, shots, engineLost, analysis, speak, data }: Args): EditActions {
  const live = useRef({ edit, clipId, shots, project, speak, data: data ?? NO_DATA });
  live.current = { edit, clipId, shots, project, speak, data: data ?? NO_DATA };
  const [opFail, setOpFail] = useState<{ op: CutOp; reason: string } | null>(null);
  const [opTick, setOpTick] = useState(0);
  const [handCuts, setHandCuts] = useState<number[]>([]);
  // an undo or redo puts the edges back as they were, so what was done by hand before it is not known any more
  useEffect(() => {
    setHandCuts([]);
  }, [edit.restores]);
  const byHand = useCallback((...ts: number[]) => setHandCuts((h) => [...h.filter((x) => !ts.some((t) => Math.abs(t - x) < 1e-6)), ...ts]), []);
  const [genFail, setGenFail] = useState<{ detail: string } | null>(null);
  const [saveFail, setSaveFail] = useState<string | null>(null);
  const [motionPartial, setMotionPartial] = useState<number | null>(null);
  /** the cuts a half-saved "Change them too" still has to clear (their times), for Try again */
  const partialAt = useRef<number[] | null>(null);
  const [unlockAsk, setUnlockAsk] = useState<{ range: EditRange; k: number; all: boolean } | null>(null);
  const [kind, setKind] = useState<"Saving…" | "Updating…">("Saving…");
  /** sends the generate or re-cut that failed once more, as it was */
  const genAgain = useRef<(() => void) | null>(null);
  /** sends the change that wasn't saved once more, as it was */
  const saveAgain = useRef<(() => void) | null>(null);
  const [generating, setGenerating] = useState(false);
  const [changed, setChanged] = useState(false);
  const [fxSave, setFxSave] = useState(false);
  const fxRef = useRef(fxSave);
  fxRef.current = fxSave;
  // another clip is open: none of this is about its edit
  useEffect(() => {
    setOpFail(null);
    setHandCuts([]);
    setGenFail(null);
    setSaveFail(null);
    setMotionPartial(null);
    partialAt.current = null;
    setUnlockAsk(null);
    genAgain.current = null;
    saveAgain.current = null;
    setGenerating(false);
    setChanged(false);
    setFxSave(false);
  }, [clipId]);

  // announcements wait for the render that carries the answer: `after` runs in an effect, with the view and error as drawn
  const [tick, setTick] = useState<{ id: number; fn: (v: EditView | null, err: ApiError | null) => void } | null>(null);
  const after = useCallback((fn: (v: EditView | null, err: ApiError | null) => void) => setTick((t) => ({ id: (t?.id ?? 0) + 1, fn })), []);
  useEffect(() => {
    if (tick) tick.fn(live.current.edit.view, live.current.edit.error);
  }, [tick]);

  // blocked by the engine (edit or not): the same reason Generate edit gives
  const view = edit.view;
  const blocked = engineLost ? ENGINE_WAIT : view?.status === "blocked" ? (generateBlock(view, analysis)?.text ?? null) : null;
  const say = useCallback((t: string) => live.current.speak(t), []);

  /** run one edit request (`again`: on Try again, with the edit read afresh first: `fresh`); `ok` says what happened once the answer is drawn */
  const run = useCallback(
    (what: "Saving…" | "Updating…", send: (fresh?: EditView) => Promise<boolean>, ok: (v: EditView | null) => string, onFail?: (err: ApiError | null) => void, gen = false, again = false) => {
      if (blocked) {
        live.current.speak(blocked);
        return;
      }
      saveAgain.current = null;
      setKind(what);
      setFxSave(false);
      setSaveFail(null);
      setMotionPartial(null);
      partialAt.current = null; // a new action: an old half save is not its business
      setOpFail(null);
      if (!onFail) setGenFail(null); // a later save failure must not read as a failed generate
      setGenerating(gen);
      const mine = live.current.clipId;
      const sent = again ? live.current.edit.refetch().then((v) => send(v ?? undefined)) : send();
      void sent.then((done) => {
        if (live.current.clipId !== mine) return; // its clip was closed: useEdit keeps the step, and says when it wasn't saved
        setGenerating(false);
        if (done) {
          setChanged(true);
          setGenFail(null);
          after((v) => live.current.speak(ok(v)));
        } else {
          saveAgain.current = () => run(what, send, ok, onFail, gen, true);
          after((_v, err) => {
            if (onFail) onFail(err);
            else {
              const r = reasonOf(err);
              setSaveFail(r);
              live.current.speak(`Not saved. ${r}`);
            }
          });
        }
      });
    },
    [blocked, after],
  );

  const doGenerate = useCallback(
    (opts: GenerateOptions, ok: (v: EditView | null) => string) => {
      run(
        "Updating…",
        () => live.current.edit.generate(opts),
        ok,
        (err) => {
          genAgain.current = () => doGenerate(opts, ok);
          setGenFail({ detail: err?.detail ?? "" });
          live.current.speak("Couldn't make the cuts. Your last cuts are unchanged.");
        },
        !live.current.edit.view?.edit,
      );
    },
    [run],
  );

  const kept = (locked: number) => (locked > 0 ? ` ${plural(locked, "locked cut")} kept.` : "");
  const generate = useCallback(
    () => doGenerate({}, (v) => `Your cut is ready: ${plural(v?.edit?.shots.length ?? 0, "cut")}.`),
    [doGenerate],
  );
  const updateEdit = useCallback(() => doGenerate({ keepSeed: true }, (v) => `Your cut is updated: ${plural(v?.edit?.shots.length ?? 0, "cut")}.`), [doGenerate]);
  const reroll = useCallback(
    (range: EditRange | "all") => {
      const all = live.current.shots;
      const inRange = range === "all" ? all : shotsIn(all, range);
      const locked = inRange.filter((s) => s.locked).length;
      doGenerate({ reroll: range }, () => `Re-cut ${plural(inRange.length - locked, "cut")}.${kept(locked)}`);
    },
    [doGenerate],
  );
  const rerollAll = useCallback(() => reroll("all"), [reroll]);
  const rerollRange = useCallback((r: EditRange) => reroll(r), [reroll]);
  const retryGenerate = useCallback(() => genAgain.current?.(), []);

  const lockOp = useCallback(
    (r: EditRange, locking: boolean) => {
      // what changes: cuts already that way aren't counted
      const n = shotsIn(live.current.shots, r).filter((s) => !!s.locked !== locking).length;
      run(
        "Saving…",
        () => live.current.edit.applyOps([{ op: locking ? "lock" : "unlock", start: r.start, end: r.end }]),
        () => `${locking ? "Locked" : "Unlocked"} ${plural(n, "cut")}.`,
      );
    },
    [run],
  );
  const lock = useCallback((r: EditRange) => lockOp(r, true), [lockOp]);
  const unlock = useCallback((r: EditRange) => lockOp(r, false), [lockOp]);
  const toggleLock = useCallback(
    (r: EditRange) => {
      const inR = shotsIn(live.current.shots, r);
      lockOp(r, !(inR.length > 0 && inR.every((s) => s.locked)));
    },
    [lockOp],
  );
  const setCamera = useCallback(
    (shot: Shot, cameraId: string) => {
      // the camera it has already: nothing to save or undo (while something saves, the cut drawn may not be the one to come)
      if (shot.camera_id === cameraId && !live.current.edit.saving) return;
      const cam = live.current.project.cameras.find((c) => c.id === cameraId);
      run(
        "Saving…",
        () => live.current.edit.applyOps([{ op: "set_camera", t: shot.start, camera_id: cameraId }]),
        () => {
          byHand(shot.start);
          return `${cam?.label ?? "Camera"} on cut at ${clockWords(shot.start)}, locked.`;
        },
      );
    },
    [run, byHand],
  );

  const askUnlock = useCallback((r: EditRange) => {
    const k = shotsIn(live.current.shots, r).filter((s) => s.locked).length;
    if (k > 0) setUnlockAsk({ range: r, k, all: k === live.current.shots.filter((s) => s.locked).length });
    else live.current.speak("No locked cuts.");
  }, []);
  const askRef = useRef(unlockAsk);
  askRef.current = unlockAsk;
  const confirmUnlock = useCallback(() => {
    const a = askRef.current;
    setUnlockAsk(null);
    if (a) unlock(a.range);
  }, [unlock]);
  const toggleLockKey = useCallback(
    (r: EditRange) => {
      const inR = shotsIn(live.current.shots, r);
      if (inR.length > 1 && inR.every((s) => s.locked)) askUnlock(r);
      else toggleLock(r);
    },
    [askUnlock, toggleLock],
  );
  const projectId = useCallback(() => live.current.project.id, []);
  const retrySave = useCallback(() => {
    const ts = partialAt.current;
    if (!ts) {
      const motion = fxRef.current;
      saveAgain.current?.();
      setFxSave(motion); // still a Motion change: its panel shows how it goes
      return;
    }
    // half saved: rebuild the clears from the fresh view (cuts that still have their own Motion) and send them, one undo step
    let left: number[] = [];
    let fresh = true;
    run(
      "Saving…",
      async () => {
        const v = await live.current.edit.refetch();
        if (!v) {
          fresh = false;
          return false;
        } // no fresh view (it failed or went stale): do not claim anything, keep the half-saved message
        left = ts.filter((t) => v?.edit?.shots.some((s) => s.start - EPS <= t && t < s.end - EPS && s.motion != null));
        if (!left.length) return true;
        return live.current.edit.applyOps(left.map((t) => cutMotionOp(t, null)), "Change Motion");
      },
      () => {
        partialAt.current = null;
        return "Motion changed for every cut.";
      },
      (err) => {
        setGenFail(null);
        if (left.length || !fresh) {
          const n = left.length || ts.length;
          partialAt.current = left.length ? left : ts;
          setMotionPartial(n);
          live.current.speak(motionPartialText(n));
          return;
        }
        const r = reasonOf(err);
        setSaveFail(r);
        live.current.speak(`Not saved. ${r}`);
      },
    );
    setFxSave(true);
  }, [run]);
  const cancelUnlock = useCallback(() => setUnlockAsk(null), []);

  const settings = useCallback(
    (patch: Built<EditSettingsPatch>, ok: string, label?: string) => run("Updating…", () => live.current.edit.setSettings(patch, label), () => ok),
    [run],
  );
  /** a patch named against the settings now (the undo label: "Change all drops"), and built against the ones saved when its turn comes: a list holds what the change before it left */
  const ladder = useCallback(
    (build: (s: EditSettings, d: Data) => EditSettingsPatch, ok?: string) => {
      const view = live.current.edit.view;
      if (!view) return;
      const d = live.current.data;
      const patch = build(view.settings, d);
      const label = settingsLabel(patch, { settings: view.settings, data: d });
      settings((v) => build(v.settings, d), ok ?? `${label.replace(/^Change /, "Changed ")}.`, label);
    },
    [settings],
  );
  const clampMix = (r: Record<string, number>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, clampTyped(v)]));
  const setEnergy = useCallback((e: Energy, cover = false) => ladder((s, d) => energyPatch(s, d, e, cover), "Energy changed."), [ladder]);
  const setPlan = useCallback((p: ShotPlan) => settings({ plan: p }, `Shot plan: ${planWord(p)}.`, "Change shot plan"), [settings]);
  const setRatios = useCallback((r: Record<string, number>, cover = false) => ladder((s, d) => setMixPatch(s, d, clampMix(r), cover), "Camera mix changed."), [ladder]);
  const setKindV = useCallback<EditActions["setKind"]>(
    (k, change, cover = false) => ladder((s, d) => kindPatch(s, d, k, change.ratios ? { ...change, ratios: clampMix(change.ratios) } : change, cover)),
    [ladder],
  );
  const setSong = useCallback<EditActions["setSong"]>(
    (id, change, cover = false) => ladder((s, d) => songPatch(s, d, id, change.ratios ? { ...change, ratios: clampMix(change.ratios) } : change, cover)),
    [ladder],
  );
  const setRange = useCallback<EditActions["setRange"]>(
    (r, change) => ladder((s, d) => rangePatch(s, d, r, change.ratios ? { ...change, ratios: clampMix(change.ratios) } : change)),
    [ladder],
  );
  const rerollMany = useCallback<EditActions["rerollMany"]>(
    (ranges, label) => {
      if (!ranges.length) return;
      const all = live.current.shots;
      const inRange = all.filter((s) => ranges.some((r) => s.end > r.start + EPS && s.start < r.end - EPS));
      const locked = inRange.filter((s) => s.locked).length;
      doGenerate({ rerolls: ranges, label }, () => `Re-cut ${plural(inRange.length - locked, "cut")}.${kept(locked)}`);
    },
    [doGenerate],
  );

  /** a shot op; a refusal's plain reason goes to the control that sent it (opFail), anything else is "Not saved" */
  const outRef = useRef(false);
  const opOut = useCallback(() => outRef.current, []);
  const opRun = useCallback(
    (op: CutOp, ops: ShotOp[], ok: () => string, touched: (v: EditView | null) => number[]) => {
      outRef.current = !blocked;
      const was = edgesOf(live.current.edit.view);
      run(
        "Saving…",
        // the cuts are not as they were: the answer was lost, not the change, and a merge sent twice takes in one cut more
        (fresh) => (fresh && edgesOf(fresh) !== was ? Promise.resolve(true) : live.current.edit.applyOps(ops)),
        (v) => {
          outRef.current = false;
          byHand(...touched(v));
          setOpTick((n) => n + 1);
          return ok();
        },
        (err) => {
        outRef.current = false;
        const r = live.current.edit.refused;
        if (r) {
          setOpFail({ op, reason: r.reason ?? r.detail });
          live.current.speak(r.reason ?? r.detail);
        } else {
          const why = reasonOf(err);
          setSaveFail(why);
          live.current.speak(`Not saved. ${why}`);
        }
      },
      );
    },
    [run, byHand, blocked],
  );
  useEffect(() => void (outRef.current = false), [clipId]);
  /** the starts of the cuts in the answer that overlap [a, b] (what an op changed) */
  const startsIn = (v: EditView | null, a: number, b: number) => (v?.edit?.shots ?? []).filter((x) => x.end > a + EPS && x.start < b - EPS).map((x) => x.start);
  const setLength = useCallback<EditActions["setLength"]>(
    (shot, beats) => {
      const n = cutLabel(shot, { shots: live.current.shots });
      opRun("set_length", [{ op: "set_length", t: mid(shot), beats }], () => `${n}: ${plural(beats, "beat")}, locked.`, (v) => startsIn(v, shot.start, shot.start + EPS * 10));
    },
    [opRun],
  );
  const moveEdge = useCallback<EditActions["moveEdge"]>(
    (t, to) => opRun("move_edge", [{ op: "move_edge", t, to }], () => "Cut moved, locked.", (v) => startsIn(v, Math.min(t, to) - EPS * 10, Math.max(t, to) + EPS * 10)),
    [opRun],
  );
  const setAim = useCallback<EditActions["setAim"]>(
    (shot, aim, all = false) => {
      const cam = live.current.project.cameras.find((c) => c.id === shot.camera_id)?.label ?? "This angle";
      const n = all ? `Every cut of ${cam}` : cutLabel(shot, { shots: live.current.shots });
      const how = aim ? { hold: "holds still", follow: "follows the DJ", move: "moves" }[aim.mode] : "is aimed as its angle";
      opRun("set_aim", [{ op: "set_aim", t: mid(shot), aim, ...(all && { all }) }], () => `${n} ${how}${aim ? ", locked" : ""}.`, () => (aim && !all ? [shot.start] : []));
    },
    [opRun],
  );
  const split = useCallback<EditActions["split"]>(
    (shot, t) => {
      const n = cutLabel(shot, { shots: live.current.shots });
      opRun("split", [{ op: "split", t }], () => `Split ${n} at ${clockWords(t)}. Both halves locked.`, (v) => startsIn(v, shot.start, shot.end));
    },
    [opRun],
  );
  const mergeNext = useCallback<EditActions["mergeNext"]>(
    (shot) => {
      const n = cutLabel(shot, { shots: live.current.shots });
      opRun("merge_next", [{ op: "merge_next", t: mid(shot) }], () => `Merged ${n} with the next cut, locked.`, (v) => startsIn(v, shot.start, shot.start + EPS * 10));
    },
    [opRun],
  );
  const setPart = useCallback<EditActions["setPart"]>(
    (part, change) => {
      const ratios = change.ratios ? Object.fromEntries(Object.entries(change.ratios).map(([k, v]) => [k, clampTyped(v)])) : change.ratios;
      const next = (s: EditSettings) => withPartOverride(s.part_overrides, part, "ratios" in change ? { ...change, ratios } : change);
      settings((v) => ({ part_overrides: next(v.settings) }), "ratios" in change ? "Section camera mix changed." : "Section cut rate changed.", "ratios" in change ? "Change camera mix" : "Change section cut rate");
    },
    [settings],
  );

  const setCutFeature = useCallback<EditActions["setCutFeature"]>((patch, ok, label) => settings(patch, ok, label), [settings]);
  const setMotionStyle = useCallback<EditActions["setMotionStyle"]>(
    (patch, ok, label) => {
      run("Saving…", () => live.current.edit.setEffects(patch, label), () => ok);
      setFxSave(true);
    },
    [run],
  );
  const keepShuffle = useCallback<EditActions["keepShuffle"]>(
    (range, seed, n) => {
      const all = live.current.shots;
      const locked = shotsIn(all, range).filter((s) => s.locked).length;
      run("Updating…", () => live.current.edit.applyShuffle(range, seed, `Shuffle ${plural(n, "cut")}`), (v) => `Shuffled: ${plural(shotsIn(v?.edit?.shots ?? [], range).length, "cut")} here now.${kept(locked)}`);
    },
    [run],
  );

  // ---- Motion ----
  const clampFx = (x: EffectSetting): EffectSetting => ({ ...x, intensity: Math.min(100, Math.max(0, Math.round(x.intensity))) });
  const words = (x: EffectSetting, what?: string) => what ?? presetName(x);
  /** the Motion settings, data and edit now (a change is named against them) */
  const motionNow = useCallback((): MotionNow | null => {
    const v = live.current.edit.view;
    return v ? { fx: v.effects, d: live.current.data, e: v.edit } : null;
  }, []);
  /** one Motion change: the settings patch and the cuts it clears, one request or one undo step, made from the edit as saved when its turn comes */
  const motionRun = useCallback(
    (make: (m: MotionNow) => MotionChange, label: string, ok: string, preset?: MotionPreset, cover = false) => {
      const m = motionNow();
      if (!m) return;
      const first = make(m);
      if (!Object.keys(first.patch).length && !first.cuts.length) return;
      let cuts = first.cuts;
      const later = (v: EditView) => make({ fx: v.effects, d: m.d, e: v.edit });
      const patch = (v: EditView) => later(v).patch;
      const ops = (v: EditView) => (cuts = later(v).cuts).map((t) => cutMotionOp(t, null));
      let partial = false;
      run(
        "Saving…",
        () =>
          preset ? live.current.edit.applyMotionPreset(preset, cover, ops, label, () => (partial = true))
          : (cuts.length ? live.current.edit.setEffectsAndOps(patch, ops, label, () => (partial = true)) : live.current.edit.setEffects(patch, label)),
        () => ok,
        (err) => {
          // the settings took, the cuts' clears did not: not "Not saved"
          setGenFail(null);
          if (partial) {
            partialAt.current = cuts;
            setMotionPartial(cuts.length);
            live.current.speak(motionPartialText(cuts.length));
            return;
          }
          const r = reasonOf(err);
          setSaveFail(r);
          live.current.speak(`Not saved. ${r}`);
        },
      );
      setFxSave(true);
    },
    [run, motionNow],
  );
  const motionSet = useCallback<EditActions["motionSet"]>(
    (setting, cover = false, what) => {
      const m = motionNow();
      if (!m) return;
      const next = clampFx(setting);
      const cur = m.fx.motion;
      const ok = what ? `${what}.` : next.on !== cur.on ? `Motion ${next.on ? "on" : "off"}.` : `Motion: ${presetName(next)}.`;
      motionRun((x) => setMotionChange(x.fx, x.d, x.e, next, cover), "Change Motion", ok);
    },
    [motionRun, motionNow],
  );
  const motionPreset = useCallback<EditActions["motionPreset"]>(
    (preset, cover = false) => {
      motionRun((x) => setMotionChange(x.fx, x.d, x.e, preset.setting, cover), "Change Motion", `Motion: ${preset.name}.`, preset, cover);
    },
    [motionRun],
  );
  const motionClear = useCallback(() => {
    motionRun((x) => setMotionChange(x.fx, x.d, x.e, x.fx.motion, true), "Clear own Motion", "Everything uses the same Motion again.");
  }, [motionRun]);
  const motionKind = useCallback<EditActions["motionKind"]>(
    (k, setting, cover = false, what) => {
      const next = setting && clampFx(setting);
      const name = kindName(k);
      motionRun((x) => kindMotionChange(x.fx, x.d, x.e, k, next, cover), `${next ? "Change" : "Reset"} Motion for ${name.toLowerCase()}`, next ? `${name}: ${words(next, what)}.` : `${name}: Motion reset.`);
    },
    [motionRun],
  );
  const motionSong = useCallback<EditActions["motionSong"]>(
    (id, setting, cover = false, what) => {
      const m = motionNow();
      if (!m) return;
      const i = m.d.songs.findIndex((x) => x.id === id);
      if (i < 0) return;
      const next = setting && clampFx(setting);
      const name = songName(m.d.songs[i], i);
      motionRun((x) => songMotionChange(x.fx, x.d, x.e, id, next, cover), `${next ? "Change" : "Reset"} Motion for ${name}`, next ? `${name}: ${words(next, what)}.` : `${name}: Motion reset.`);
    },
    [motionRun, motionNow],
  );
  const motionSections = useCallback<EditActions["motionSections"]>(
    (parts, setting, cover = false, what) => {
      const m = motionNow();
      if (!m || !parts.length) return;
      // each section its own setting: one change after the other, against the list the last one left
      const make = (x: MotionNow): MotionChange => {
        let fx: EffectSettings = x.fx;
        const cuts: number[] = [];
        for (const p of parts) {
          const s = setting(p);
          const c = partsMotionChange(fx, [p], x.e, s && clampFx(s), cover);
          fx = { ...fx, parts: c.patch.parts ?? fx.parts };
          cuts.push(...c.cuts);
        }
        return { patch: { parts: fx.parts }, cuts };
      };
      const first = parts.length === 1 ? m.d.parts.find((x) => Math.abs(x.start - parts[0].start) < EPS && Math.abs(x.end - parts[0].end) < EPS) : undefined;
      const name = first ? sectionName(first, m.d, true) : plural(parts.length, "section");
      const s0 = setting(parts[0]);
      const reset = parts.every((p) => setting(p) == null);
      motionRun(make, `${reset ? "Reset" : "Change"} Motion for ${name}`, reset || !s0 ? `${name}: Motion reset.` : `${name}: ${words(clampFx(s0), what)}.`);
    },
    [motionRun, motionNow],
  );
  const motionCuts = useCallback<EditActions["motionCuts"]>(
    (picked, setting, what) => {
      if (!picked.length) return;
      const shots = live.current.shots;
      const ops = picked.map((x) => {
        const s = setting(x);
        return cutMotionOp(mid(x), s && clampFx(s));
      });
      const name = picked.length === 1 ? cutLabel(picked[0], { shots }) : plural(picked.length, "cut");
      const s0 = setting(picked[0]);
      const ok = s0 ? `${name}: ${words(clampFx(s0), what)}, locked.` : `${name} uses the section's Motion.`;
      // setting a cut's own Motion is a hand change ("Locked: set by hand" on Cuts); clearing it is not
      opRun("set_motion", ops, () => ok, () => (s0 ? picked.map((x) => x.start) : []));
      setFxSave(true);
    },
    [opRun],
  );

  const busy = edit.saving ? kind : null;
  return useMemo(
    () => ({
      blocked, busy, generating, changed, genFail, saveFail, motionPartial, generate, updateEdit, rerollAll, rerollRange, retryGenerate,
      toggleLock, toggleLockKey, projectId, retrySave, lock, unlock, setCamera, askUnlock, unlockAsk, confirmUnlock, cancelUnlock, setEnergy, setPlan, setRatios, setPart, fxSave, motionSet, motionKind, motionSong, motionSections, motionCuts, motionPreset, motionClear, say, setCutFeature, setMotionStyle, keepShuffle,
      setKind: setKindV, setSong, setRange, rerollMany, setLength, moveEdge, split, mergeNext, setAim, opFail, opTick, opOut, handCuts,
    }),
    [blocked, busy, generating, changed, genFail, saveFail, motionPartial, generate, updateEdit, rerollAll, rerollRange, retryGenerate, toggleLock, toggleLockKey, projectId, retrySave, lock, unlock, setCamera, askUnlock, unlockAsk, confirmUnlock, cancelUnlock, setEnergy, setPlan, setRatios, setPart, fxSave, motionSet, motionKind, motionSong, motionSections, motionCuts, motionPreset, motionClear, say, setCutFeature, setMotionStyle, keepShuffle, setKindV, setSong, setRange, rerollMany, setLength, moveEdge, split, mergeNext, setAim, opFail, opTick, opOut, handCuts],
  );
}
