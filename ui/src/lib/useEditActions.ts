import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "../api/client";
import type { AnalysisData, EditRange, EditSettings, EditSettingsPatch, EditView, EffectKind, EffectSetting, EffectSettingsPatch, PartEffects, PartKind, PartRate, Project, Shot, ShotOp } from "../api/types";
import { energyPatch, kindPatch, rangePatch, setMixPatch, songPatch, type KindChange, type SectionChange, type SongChange } from "./cutsEdit";
import { settingsLabel } from "./edit";
import { cutLabel } from "./ladder";
import { FX_NAME, withPartFx } from "./effectsPanel";
import { clockWords, clampTyped, generateBlock, plural, withPartOverride, type AnalysisBrief, type Energy } from "./editPanel";
import type { EditHook, GenerateOptions } from "./useEdit";

export const ENGINE_WAIT = "Reconnecting to the engine…";
export const ALL_LOCKED = "Every shot is locked. Unlock some to re-roll.";
export const NO_SELECTION_SAY = "Select shots to re-roll, or use Re-roll all.";

const EPS = 1e-6;
export const shotsIn = (shots: Shot[], r: EditRange): Shot[] => shots.filter((s) => s.end > r.start + EPS && s.start < r.end - EPS);

/** A shot op the engine can refuse with a plain reason; the control that sent it shows the reason. */
export type CutOp = "set_length" | "move_edge" | "split" | "merge_next";
type Data = Pick<AnalysisData, "songs" | "parts" | "drops">;
const NO_DATA: Data = { songs: [], parts: [], drops: [] };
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
  /** a generate / re-roll / update that failed (the last edit is unchanged) */
  genFail: { detail: string } | null;
  /** a "Not saved" reason for any other failed request: null, or the words after "Not saved." */
  saveFail: string | null;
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
  /** "Not saved. Retry": ask the engine for the edit again and clear the message */
  retrySave: () => void;
  lock: (r: EditRange) => void;
  unlock: (r: EditRange) => void;
  setCamera: (shot: Shot, cameraId: string) => void;
  /** open the "Unlock all shots?" dialog for a range */
  askUnlock: (r: EditRange) => void;
  unlockAsk: { range: EditRange; k: number } | null;
  confirmUnlock: () => void;
  cancelUnlock: () => void;
  /** `cover`: "Change them too" (also clears what the change would not reach); one request, one undo step */
  setEnergy: (e: Energy, cover?: boolean) => void;
  setRatios: (r: Record<string, number>, cover?: boolean) => void;
  /** a kind's cut rate, build ramp or camera mix ("All drops") */
  setKind: (kind: PartKind, change: KindChange, cover?: boolean) => void;
  /** a song's cut rate or camera mix */
  setSong: (songId: string, change: SongChange, cover?: boolean) => void;
  /** written to every section the range covers (a section is a range of one) */
  setRange: (range: EditRange, change: SectionChange) => void;
  /** re-roll several ranges as one step ("Re-roll all drops") */
  rerollMany: (ranges: EditRange[], label: string) => void;
  /** shot ops: each locks the cuts it touches */
  setLength: (shot: Shot, beats: number) => void;
  moveEdge: (t: number, to: number) => void;
  split: (shot: Shot, t: number) => void;
  mergeNext: (shot: Shot) => void;
  /** the last shot op the engine refused and its reason (cleared by the next action) */
  opFail: { op: CutOp; reason: string } | null;
  /** counts the shot ops the engine took (length, move, split, merge): the selection follows the cut after one */
  opTick: number;
  /** starts of the cuts changed by hand this session (length, split, merge, a moved edge, a camera): "Locked: set by hand" */
  handCuts: number[];
  /** a part's cut rate and / or camera mix override (null clears it): part_overrides, keyed by a time inside the part */
  setPart: (part: EditRange, change: { rate?: PartRate | null; ratios?: Record<string, number> | null }) => void;
  /** the last request was an effects change: the Effects section shows its save state, the panel foot does not */
  fxSave: boolean;
  /** switch an effect on or off, or set its strength (rounded to 5, 0–100); saved as the project's setting */
  setEffect: (kind: EffectKind, change: Partial<EffectSetting>) => void;
  /** a part's own effects (null: use the project's); `parts` is sent whole */
  setPartFx: (part: EditRange, effects: PartEffects["effects"] | null) => void;
  say: (text: string) => void;
}

interface Args {
  edit: EditHook;
  project: Pick<Project, "cameras" | "id">;
  shots: Shot[];
  engineLost: boolean;
  /** the music analysis, for the reason when the engine says the edit is blocked */
  analysis: AnalysisBrief;
  speak: (text: string) => void;
  /** the song map (kind, song and section changes are named and written against it) */
  data?: Data | null;
}

const reasonOf = (e: ApiError | null) => (!e || e.status === 0 ? "Retry" : e.detail || "Try again.");

/** The edit verbs: each runs one request on useEdit, then (once the new view has been drawn) announces the result. */
export function useEditActions({ edit, project, shots, engineLost, analysis, speak, data }: Args): EditActions {
  const live = useRef({ edit, shots, project, speak, data: data ?? NO_DATA });
  live.current = { edit, shots, project, speak, data: data ?? NO_DATA };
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
  const [unlockAsk, setUnlockAsk] = useState<{ range: EditRange; k: number } | null>(null);
  const [kind, setKind] = useState<"Saving…" | "Updating…">("Saving…");
  const lastGen = useRef<GenerateOptions>({});
  const [generating, setGenerating] = useState(false);
  const [changed, setChanged] = useState(false);
  const [fxSave, setFxSave] = useState(false);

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

  /** run one edit request; `ok` says what happened once the answer is drawn */
  const run = useCallback(
    (what: "Saving…" | "Updating…", send: () => Promise<boolean>, ok: (v: EditView | null) => string, onFail?: (err: ApiError | null) => void, gen = false) => {
      if (blocked) {
        live.current.speak(blocked);
        return;
      }
      setKind(what);
      setFxSave(false);
      setSaveFail(null);
      setOpFail(null);
      if (!onFail) setGenFail(null); // a later save failure must not read as a failed generate
      setGenerating(gen);
      void send().then((done) => {
        setGenerating(false);
        if (done) {
          setChanged(true);
          setGenFail(null);
          after((v) => live.current.speak(ok(v)));
        } else {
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
      lastGen.current = opts;
      run(
        "Updating…",
        () => live.current.edit.generate(opts),
        ok,
        (err) => {
          setGenFail({ detail: err?.detail ?? "" });
          live.current.speak("Couldn't generate the edit. Your last edit is unchanged.");
        },
        !live.current.edit.view?.edit,
      );
    },
    [run],
  );

  const kept = (locked: number) => (locked > 0 ? ` ${plural(locked, "locked shot")} kept.` : "");
  const generate = useCallback(
    () => doGenerate({}, (v) => `Edit ready: ${plural(v?.edit?.shots.length ?? 0, "shot")}, Alive ${Math.round(v?.edit?.stats.alive ?? 0)}.`),
    [doGenerate],
  );
  const updateEdit = useCallback(() => doGenerate({ keepSeed: true }, (v) => `Edit updated: ${plural(v?.edit?.shots.length ?? 0, "shot")}, Alive ${Math.round(v?.edit?.stats.alive ?? 0)}.`), [doGenerate]);
  const reroll = useCallback(
    (range: EditRange | "all") => {
      const all = live.current.shots;
      const inRange = range === "all" ? all : shotsIn(all, range);
      const locked = inRange.filter((s) => s.locked).length;
      doGenerate({ reroll: range }, () => `Re-rolled ${plural(inRange.length - locked, "shot")}.${kept(locked)}`);
    },
    [doGenerate],
  );
  const rerollAll = useCallback(() => reroll("all"), [reroll]);
  const rerollRange = useCallback((r: EditRange) => reroll(r), [reroll]);
  const retryGenerate = useCallback(() => {
    const o = lastGen.current;
    if (o.keepSeed) updateEdit();
    else if (o.reroll) reroll(o.reroll);
    else generate();
  }, [generate, updateEdit, reroll]);

  const lockOp = useCallback(
    (r: EditRange, locking: boolean) => {
      const n = shotsIn(live.current.shots, r).length;
      run(
        "Saving…",
        () => live.current.edit.applyOps([{ op: locking ? "lock" : "unlock", start: r.start, end: r.end }]),
        () => `${locking ? "Locked" : "Unlocked"} ${plural(n, "shot")}.`,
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
      const cam = live.current.project.cameras.find((c) => c.id === cameraId);
      run(
        "Saving…",
        () => live.current.edit.applyOps([{ op: "set_camera", t: shot.start, camera_id: cameraId }]),
        () => {
          byHand(shot.start);
          return `${cam?.label ?? "Camera"} on shot at ${clockWords(shot.start)}, locked.`;
        },
      );
    },
    [run, byHand],
  );

  const askUnlock = useCallback((r: EditRange) => {
    const k = shotsIn(live.current.shots, r).filter((s) => s.locked).length;
    if (k > 0) setUnlockAsk({ range: r, k });
    else live.current.speak("No locked shots.");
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
    setSaveFail(null);
    void live.current.edit.refetch();
  }, []);
  const cancelUnlock = useCallback(() => setUnlockAsk(null), []);

  const settings = useCallback(
    (patch: EditSettingsPatch, ok: string, label?: string) => run("Updating…", () => live.current.edit.setSettings(patch, label), () => ok),
    [run],
  );
  /** a patch built against the settings now, named against them (the undo label: "Change all drops") */
  const ladder = useCallback(
    (build: (s: EditSettings, d: Data) => EditSettingsPatch, ok?: string) => {
      const view = live.current.edit.view;
      if (!view) return;
      const d = live.current.data;
      const patch = build(view.settings, d);
      const label = settingsLabel(patch, { settings: view.settings, data: d });
      settings(patch, ok ?? `${label.replace(/^Change /, "Changed ")}.`, label);
    },
    [settings],
  );
  const clampMix = (r: Record<string, number>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, clampTyped(v)]));
  const setEnergy = useCallback((e: Energy, cover = false) => ladder((s, d) => energyPatch(s, d, e, cover), "Energy changed."), [ladder]);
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
      doGenerate({ rerolls: ranges, label }, () => `Re-rolled ${plural(inRange.length - locked, "shot")}.${kept(locked)}`);
    },
    [doGenerate],
  );

  /** a shot op; a refusal's plain reason goes to the control that sent it (opFail), anything else is "Not saved" */
  const opRun = useCallback(
    (op: CutOp, ops: ShotOp[], ok: () => string, touched: (v: EditView | null) => number[]) =>
      run(
        "Saving…",
        () => live.current.edit.applyOps(ops),
        (v) => {
          byHand(...touched(v));
          setOpTick((n) => n + 1);
          return ok();
        },
        (err) => {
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
      ),
    [run, byHand],
  );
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
      const cur = live.current.edit.view?.settings.part_overrides ?? [];
      const ratios = change.ratios ? Object.fromEntries(Object.entries(change.ratios).map(([k, v]) => [k, clampTyped(v)])) : change.ratios;
      const next = withPartOverride(cur, part, "ratios" in change ? { ...change, ratios } : change);
      settings({ part_overrides: next }, "ratios" in change ? "Part camera mix changed." : "Part cut rate changed.", "ratios" in change ? "Change camera mix" : "Change part cut rate");
    },
    [settings],
  );

  const fxRun = useCallback(
    (patch: EffectSettingsPatch, ok: string, label: string) => {
      run("Saving…", () => live.current.edit.setEffects(patch, label), () => ok);
      setFxSave(true);
    },
    [run],
  );
  const setEffect = useCallback<EditActions["setEffect"]>(
    (kind, change) => {
      const cur = live.current.edit.view?.effects[kind];
      if (!cur) return;
      const intensity = change.intensity === undefined ? cur.intensity : Math.min(100, Math.max(0, Math.round(change.intensity / 5) * 5));
      const next: EffectSetting = { on: change.on ?? cur.on, intensity };
      const name = FX_NAME[kind];
      if (next.on !== cur.on) fxRun({ [kind]: next }, `${name} ${next.on ? "on" : "off"}.`, `Turn ${next.on ? "on" : "off"} ${name}`);
      else if (next.intensity !== cur.intensity) fxRun({ [kind]: next }, `${name} strength ${next.intensity}.`, `Change ${name} strength`);
    },
    [fxRun],
  );
  const setPartFx = useCallback<EditActions["setPartFx"]>(
    (part, effects) => {
      const cur = live.current.edit.view?.effects.parts ?? [];
      fxRun({ parts: withPartFx(cur, part, effects) }, effects ? "Effects changed in this part." : "Using the project's effects here.", effects ? "Change effects in this part" : "Use project effects here");
    },
    [fxRun],
  );

  const busy = edit.saving ? kind : null;
  return useMemo(
    () => ({
      blocked, busy, generating, changed, genFail, saveFail, generate, updateEdit, rerollAll, rerollRange, retryGenerate,
      toggleLock, toggleLockKey, projectId, retrySave, lock, unlock, setCamera, askUnlock, unlockAsk, confirmUnlock, cancelUnlock, setEnergy, setRatios, setPart, fxSave, setEffect, setPartFx, say,
      setKind: setKindV, setSong, setRange, rerollMany, setLength, moveEdge, split, mergeNext, opFail, opTick, handCuts,
    }),
    [blocked, busy, generating, changed, genFail, saveFail, generate, updateEdit, rerollAll, rerollRange, retryGenerate, toggleLock, toggleLockKey, projectId, retrySave, lock, unlock, setCamera, askUnlock, unlockAsk, confirmUnlock, cancelUnlock, setEnergy, setRatios, setPart, fxSave, setEffect, setPartFx, say, setKindV, setSong, setRange, rerollMany, setLength, moveEdge, split, mergeNext, opFail, opTick, handCuts],
  );
}
