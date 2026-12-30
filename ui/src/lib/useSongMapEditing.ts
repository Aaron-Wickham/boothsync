import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/client";
import type { AnalysisData, Job } from "../api/types";
import { useClaimAnnouncements, useSpeechQueue } from "./announce";
import { describeError } from "./errors";
import { usePlayheadSelect, type PlayheadStore } from "./playhead";
import {
  COPY,
  mapState,
  nextCheck,
  noDropThatWay,
  preRoll,
  resolveSelection,
  selectionTime,
  songAt,
  stepDrop,
  toCheck,
  type MapState,
  type Resolved,
  type SelectFn,
  type Selection,
} from "./songMap";
import { applyOptimistic, boundaryDragTarget, edits, PAUSED, PHRASE_BARS, stepDownbeat, type Edit, type Optimistic } from "./songMapEdit";
import { useAnalysis } from "./useAnalysis";
import { useSongMapEdits, type SongMapEdits } from "./useSongMapEdits";
import type { Project } from "../api/types";


interface Options {
  project: Project;
  /** engine lost: the last map stays, read-only */
  engineLost: boolean;
  masterSet: boolean;
  seekTo: (t: number) => void;
  play: () => void;
  /** the playhead now (read at key time) */
  now: () => number;
  /** it is playing now (read at key time) */
  playing?: () => boolean;
  /** the playhead (Split here reads the song under it, re-rendering only when that song changes) */
  playhead: PlayheadStore;
  /** ⇧N outside Drops: the next line of the "To check" list; false when it has none, and the song map's own is next */
  nextCheck?: () => boolean;
}

export interface SongMapEditing {
  ms: MapState;
  /** polite live-region text */
  spoken: string;
  /** speak through the song map's live region */
  announce: (text: string) => void;
  selection: Selection | null;
  resolved: Resolved | null;
  select: SelectFn;
  setSelection: (s: Selection | null) => void;
  checkNext: () => void;
  edits: SongMapEdits;
  /** run an edit (paused while read-only) */
  edit: (e: Edit) => void;
  /** a drag in progress: drawn like a queued edit */
  setPreview: (o: Optimistic | null) => void;
  /** play from 2 bars before `t` */
  playFrom: (t: number) => void;
  /** select a song or part and focus its Name field */
  rename: (sel: Selection) => void;
  /** bumps when the Name field should take focus; `consumed`: the last request a field served */
  renameToken: number;
  renameConsumed: { current: number };
  /** the index of the song under the playhead, or -1 */
  playheadSong: number;
  freeStems: () => Promise<string>;
  rerunFromDialog: () => Promise<void>;
  rerunNow: () => void;
  rerunError: string | null;
  reload: () => void;
  /** the music analysis as a job, for its progress bar (its time left is drawn where the bar is, from the live jobs) */
  analysisJob: Job | null;
  /** the song map's keys; true when the key was handled */
  onKey: (e: KeyboardEvent) => boolean;
}

const MB = 1024 * 1024;
const sizeText = (b: number) => (b >= 1024 * MB ? `${(b / (1024 * MB)).toFixed(1)} GB` : `${Math.round(b / MB)} MB`);

/**
 * Everything the Timeline needs for the song map: the analysis and its state, the selection (by
 * kind and time, never by id), the edit queue with undo, re-run, and the song map keys.
 */
export function useSongMapEditing(o: Options): SongMapEditing {
  const { project, engineLost, masterSet, seekTo, play } = o;
  const opts = useRef(o);
  opts.current = o;
  const [spoken, say] = useSpeechQueue();
  useClaimAnnouncements("analyze"); // "Music analysis done: 9 drops, 1 song." is said here, with the result
  const analysis = useAnalysis(project.id, {
    masterKey: `${project.master_audio?.path ?? ""}|${project.master_offline}`,
    onAnnounce: say,
  });
  const base = useMemo(
    () =>
      mapState(analysis.view, { masterSet, masterOffline: project.master_offline, engineLost, fetchError: analysis.error !== null }),
    [analysis.view, analysis.error, masterSet, project.master_offline, engineLost],
  );
  const [selection, setSelection] = useState<Selection | null>(null);
  const queue = useSongMapEdits({
    projectId: project.id,
    view: analysis.view,
    data: base.data,
    readOnly: base.readOnly,
    accept: analysis.accept,
    refetch: () => void analysis.refetch(),
    announce: say,
    selection,
    setSelection,
  });
  const [preview, setPreview] = useState<Optimistic | null>(null);
  const display = useMemo<AnalysisData | null>(() => {
    if (!queue.display || !preview) return queue.display;
    // the dragged item is drawn at its target (the origin stays as a dashed line)
    if (preview.kind === "move")
      return { ...queue.display, drops: queue.display.drops.map((d) => (d.t === preview.from ? { ...d, t: preview.to } : d)).sort((x, y) => x.t - y.t) };
    if (preview.kind === "boundary")
      return {
        ...queue.display,
        songs: queue.display.songs.map((s) => (s.start === preview.from ? { ...s, start: preview.to } : s.end === preview.from ? { ...s, end: preview.to } : s)),
      };
    if (preview.kind === "edge" || preview.kind === "music") return applyOptimistic(queue.display, [preview]);
    return queue.display;
  }, [queue.display, preview]);
  const ms = useMemo<MapState>(() => (display === base.data ? base : { ...base, data: display }), [base, display]);
  const data = ms.data;

  // while dragging, the selected item is drawn at the preview's target: resolve it there
  const shown = useMemo<Selection | null>(() => {
    if (!selection || !preview || preview.kind === "promote" || preview.kind === "dismiss" || preview.kind === "music") return selection;
    // a section edge: a selected section that starts at it follows it
    if (preview.kind === "edge") return selection.kind === "part" && Math.abs(selection.t - preview.from) < 1e-6 ? { ...selection, t: preview.to } : selection;
    const kind = preview.kind === "move" ? "drop" : "boundary";
    return selection.kind === kind && Math.abs(selection.t - preview.from) < 1e-6 ? { ...selection, t: preview.to } : selection;
  }, [selection, preview]);
  const resolved = useMemo(() => (data ? resolveSelection(data, shown) : null), [data, shown]);
  const pendingSel = queue.pending;
  useEffect(() => {
    // the item is gone (merged, removed, re-analysed away): back to the summary. A drop or boundary
    // an edit is still creating exists only once the engine answers: keep it selected meanwhile.
    const waiting = selection && pendingSel.some((p) => p.kind === selection.kind && Math.abs(p.t - selection.t) < 1e-6);
    if (selection && data && !resolved && !preview && !waiting) setSelection((now) => (now === selection ? null : now)); // not what was picked since
  }, [selection, data, resolved, preview, pendingSel]);
  const select = useCallback<SelectFn>(
    (sel, seekT) => {
      setSelection(sel);
      if (seekT !== null) seekTo(seekT);
    },
    [seekTo],
  );
  const checkNext = useCallback(() => {
    if (!data) return;
    // the drops waiting for a yes or no first (what "{k} to check" counts), then the unsure bar starts
    const items = toCheck(data);
    const drops = items.filter((x) => x.kind === "drop");
    const c = nextCheck(drops.length ? drops : items, opts.current.now());
    if (c) select({ kind: c.kind, t: c.t }, c.t);
  }, [data, select]);

  const noBeats = !!data && data.grid.beats.length === 0;
  const submit = queue.submit;
  const edit = useCallback(
    (e: Edit) => {
      if (noBeats) say(COPY.noBeats); // no bar lines to put anything on
      else submit(e);
    },
    [noBeats, submit, say],
  );
  const playFrom = useCallback(
    (t: number) => {
      if (!data) return;
      seekTo(preRoll(data.grid, t));
      play();
    },
    [data, seekTo, play],
  );
  const [renameToken, setRenameToken] = useState(0);
  const renameConsumed = useRef(0);
  const rename = useCallback(
    (sel: Selection) => {
      if (base.readOnly) {
        say(PAUSED);
        return;
      }
      setSelection(sel);
      setRenameToken((n) => n + 1);
    },
    [base.readOnly, say],
  );
  const playheadSong = usePlayheadSelect(o.playhead, (t) => (data ? (songAt(data, t)?.index ?? -1) : -1));

  // ---- re-run, stems, progress ----
  const rerunFromDialog = useCallback(async () => {
    await analysis.reanalyze();
  }, [analysis]);
  const [rerunError, setRerunError] = useState<string | null>(null);
  const rerunNow = useCallback(() => {
    setRerunError(null);
    analysis.reanalyze().catch((e) => setRerunError(describeError(e, "Couldn't start the music analysis. Try again.")));
  }, [analysis]);
  // a job that started (or a state that moved on) makes a start error old news
  useEffect(() => setRerunError(null), [analysis.view?.job_id, base.phase]);
  const reload = useCallback(() => void analysis.refetch(), [analysis]);
  const freeStems = useCallback(async () => {
    const r = await api.deleteStems(project.id);
    const text = r.deleted ? `Freed ${sizeText(r.freed_bytes)}. BoothSync makes those files again on the next analysis.` : "Nothing to free.";
    say(text);
    return text;
  }, [project.id, say]);
  const analysisJob = useMemo<Job | null>(() => {
    const v = analysis.view;
    if (!v || typeof v.progress !== "number") return null;
    return {
      id: v.job_id ?? "analysis", kind: "analyze", project_id: project.id, target: null,
      status: base.phase === "queued" ? "queued" : "running", progress: v.progress, message: v.message ?? "", error: null,
    };
  }, [analysis.view, base.phase, project.id]);

  // ---- keys ----
  const keys = useRef({ data, resolved, select, checkNext, edit, playFrom, rename, readOnly: base.readOnly, queue, say });
  keys.current = { data, resolved, select, checkNext, edit, playFrom, rename, readOnly: base.readOnly, queue, say };
  const onKey = useCallback(
    (e: KeyboardEvent): boolean => {
      const k = keys.current;
      const a = k.data;
      if (!a) return false;
      const sel = k.resolved;
      const now = opts.current.now();
      const handled = (fn: () => void) => {
        e.preventDefault();
        fn();
        return true;
      };
      const mod = e.metaKey || e.ctrlKey;
      // ⌘Z / ⇧⌘Z: undo / redo a song map edit
      // (only when there is something to undo / redo: otherwise the key is left to the browser)
      if (mod && !e.altKey && e.code === "KeyZ") {
        if (!(e.shiftKey ? k.queue.redoLabel : k.queue.undoLabel)) return false;
        return handled(e.shiftKey ? k.queue.redo : k.queue.undo);
      }
      if (mod) return false;
      // ⌥← ⌥→ (⌥⇧: a phrase): move the selected drop or song start
      if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        if (!sel || (sel.kind !== "drop" && sel.kind !== "boundary")) return false;
        const n = (e.key === "ArrowRight" ? 1 : -1) * (e.shiftKey ? PHRASE_BARS : 1);
        return handled(() => {
          if (sel.kind === "drop") {
            const to = stepDownbeat(a.grid, sel.drop.t, n);
            if (to) k.edit(edits.moveDrop(a, sel.drop, to));
          } else if (sel.kind === "boundary") {
            const to = stepDownbeat(a.grid, sel.t, n);
            const ok = to && boundaryDragTarget(a, sel.index, to.t)?.t === to.t;
            if (to && ok) k.edit(edits.moveBoundary(a, sel.index, to));
          }
        });
      }
      // [ ] step through the drops from the playhead; ⌥[ ⌥] through the possible drops
      if (!e.shiftKey && (e.code === "BracketLeft" || e.code === "BracketRight"))
        return handled(() => {
          const dir = e.code === "BracketRight" ? 1 : -1;
          const d = stepDrop(a.drops, now, dir, e.altKey ? "possible" : "drop", opts.current.playing?.());
          if (d) k.select({ kind: d.visible ? "drop" : "possible", t: d.t }, d.t);
          else k.say(noDropThatWay(dir, e.altKey ? "possible drop" : "drop"));
        });
      if (e.altKey) return false;
      if (e.shiftKey && e.code === "KeyN") return handled(() => void (opts.current.nextCheck?.() || k.checkNext()));
      if (!e.shiftKey && e.code === "KeyA" && sel) return handled(() => k.playFrom(selectionTime(sel)));
      // B / ⇧B: move beat 1 one beat later / earlier in the selected section, range or stretch
      if (e.code === "KeyB") {
        const range =
          sel?.kind === "part" ? [sel.part.start, sel.part.end] : sel?.kind === "range" ? [sel.start, sel.end] : sel?.kind === "contested" ? sel.span : null;
        if (!range) return false;
        if (e.repeat) return handled(() => {});
        return handled(() => k.edit(edits.shiftBars(range[0], range[1], e.shiftKey ? -1 : 1)));
      }
      if (e.shiftKey) return false;
      if (e.repeat && ["KeyD", "KeyS", "KeyR", "Backspace", "Delete"].includes(e.code)) return handled(() => {});
      if (!a.grid.beats.length && (e.code === "KeyD" || e.code === "KeyS")) return handled(() => k.say(COPY.noBeats));
      if (e.code === "KeyD")
        return handled(() => {
          if (sel?.kind === "possible") k.edit(edits.promote(a, sel.drop));
          else {
            const ed = edits.addDrop(a, now);
            if (ed) k.edit(ed);
          }
        });
      if (e.code === "KeyS")
        return handled(() => {
          const ed = edits.splitSong(a, now);
          if (ed) k.edit(ed);
        });
      if (e.code === "KeyR" && sel && (sel.kind === "song" || sel.kind === "part"))
        return handled(() => k.rename({ kind: sel.kind, t: sel.kind === "song" ? sel.song.start : sel.part.start }));
      if (e.key === "Backspace" || e.key === "Delete") {
        if (sel?.kind === "drop") return handled(() => k.edit(edits.removeDrop(a, sel.drop)));
        if (sel?.kind === "boundary") return handled(() => k.edit(edits.merge(sel.t)));
        // a song joins the one before; a section joins the one before
        if (sel?.kind === "song")
          return handled(() => {
            const ed = edits.deleteSong(a, sel.index);
            if (ed) k.edit(ed);
          });
        if (sel?.kind === "part")
          return handled(() => {
            const ed = edits.deletePart(a, sel.part);
            if (ed) k.edit(ed);
          });
      }
      return false;
    },
    [],
  );

  return {
    ms, spoken, announce: say, selection, resolved, select, setSelection, checkNext, edits: queue, edit, setPreview, playFrom, rename, renameToken, renameConsumed,
    playheadSong, freeStems, rerunFromDialog, rerunNow, rerunError, reload, analysisJob, onKey,
  };
}
