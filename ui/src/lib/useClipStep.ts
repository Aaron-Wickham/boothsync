/**
 * One clip open (spec §5.2): the clip, its span (as its edit says, else as the bank says) on the beat
 * grid, its first edit made by copying the set's cuts, the timeline zoomed to it, the handles' and
 * Length buttons' moves (one `set_span` each, one undo step) and Re-cut this clip.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AnalysisData, Clip } from "../api/types";
import { barsBetween, clipView, gridTimes, moveHandle, stopNote, type ClipEdge, type ClipSpanTimes, type Stopped } from "./clipHandles";
import { beatPeriod } from "./songMap";
import type { View } from "./timeline";
import type { ClipsHook } from "./useClips";
import type { EditHook } from "./useEdit";

export const RECUT_LABEL = "Re-cut this clip";

interface Args {
  /** the open clip's id, null on the list */
  clipId: string | null;
  clips: ClipsHook;
  /** the open clip's own edit */
  edit: EditHook;
  data: AnalysisData | null;
  /** why the clip's edit can't change now (useEditActions.blocked) */
  blocked: string | null;
  speak: (text: string) => void;
  /** show this view (the clip and two bars either side), once per clip opened */
  zoomTo: (v: View) => void;
  /** the clip has just opened with this span (once per open, with the zoom): the screen brings the playhead into it */
  onOpen?: (span: ClipSpanTimes) => void;
}

export interface ClipStep {
  clip: Clip | null;
  span: ClipSpanTimes | null;
  bars: number | null;
  beats: number[];
  downbeats: number[];
  /** visible drops, and the first one inside the clip */
  drops: number[];
  dropT: number | null;
  /** its first edit is being made */
  making: boolean;
  recutting: boolean;
  /** "A Reel is 60 s at most" after a handle stopped at a limit, or the engine's reason for refusing a new span */
  stop: string | null;
  /** making its first edit or Re-cut this clip failed (cleared by the next try); the engine's words come from the edit's error */
  failed: "copy" | "recut" | null;
  /** Try again after `failed`: the copy or the re-cut once more */
  retry: () => void;
  /** a span from a handle drag or a key: the stop note, then one `set_span` when it moved */
  setSpan: (next: ClipSpanTimes, stopped: Stopped) => Promise<boolean>;
  /** a Length button or `[` `]`: one beat or bar (±4) */
  move: (edge: ClipEdge, dBeats: number) => Promise<boolean>;
  recut: () => void;
}

const EPS = 1e-6;
const same = (a: ClipSpanTimes, b: ClipSpanTimes) => Math.abs(a.start - b.start) < EPS && Math.abs(a.end - b.end) < EPS;

export function useClipStep({ clipId, clips, edit, data, blocked, speak, zoomTo, onOpen }: Args): ClipStep {
  const clip = useMemo(() => (clipId ? (clips.clips.find((c) => c.id === clipId) ?? null) : null), [clipId, clips.clips]);
  const view = edit.view;
  const fromEdit = view?.clip && view.clip.id === clipId ? view.clip : null;
  const start = fromEdit?.start ?? clip?.start ?? null;
  const end = fromEdit?.end ?? clip?.end ?? null;
  const span = useMemo(() => (start !== null && end !== null ? { start, end } : null), [start, end]);
  const grid = data?.grid ?? null;
  const { beats, downbeats } = useMemo(() => gridTimes(grid), [grid]);
  const drops = useMemo(() => (data?.drops ?? []).filter((d) => d.visible).map((d) => d.t), [data]);
  const dropT = span ? (drops.find((t) => t >= span.start - EPS && t < span.end) ?? null) : null;
  const bars = span ? barsBetween(beats, span.start, span.end) : null;

  const [stop, setStop] = useState<string | null>(null);
  /** counts failed set_span requests: each one's refusal reason is read after its render */
  const [spanFailed, setSpanFailed] = useState(0);
  const [making, setMaking] = useState(false);
  const [recutting, setRecutting] = useState(false);
  const [failed, setFailed] = useState<"copy" | "recut" | null>(null);
  useEffect(() => {
    setStop(null);
    setFailed(null);
  }, [clipId]);

  // the first open of a clip without an edit makes it: the set's cuts copied over its span
  const made = useRef(new Set<string>());
  const noEdit = !!clipId && view?.status === "none" && !view.edit && !edit.error && !blocked;
  const { generate } = edit;
  const copy = useCallback(() => {
    setMaking(true);
    setFailed(null);
    void generate({ copy: true }).then((ok) => {
      setMaking(false);
      if (!ok) setFailed("copy");
    });
  }, [generate]);
  useEffect(() => {
    if (!noEdit || !clipId || made.current.has(clipId)) return;
    made.current.add(clipId); // once per clip: a failure waits for Try again
    copy();
  }, [noEdit, clipId, copy]);

  // the timeline zooms to the clip once per open, as soon as its span is known (and the screen brings the playhead in)
  const zoomed = useRef<string | null>(null);
  const zoomLive = useRef(zoomTo);
  zoomLive.current = zoomTo;
  const openLive = useRef(onOpen);
  openLive.current = onOpen;
  useEffect(() => {
    if (!clipId) {
      zoomed.current = null;
      return;
    }
    if (!span || zoomed.current === clipId) return;
    zoomed.current = clipId;
    zoomLive.current(clipView(span, beats, grid ? beatPeriod(grid) : 0.5));
    openLive.current?.(span);
  }, [clipId, span, beats, grid]);

  // keys pressed before the engine answers build on the span asked for, not the one drawn
  const asked = useRef<ClipSpanTimes | null>(null);
  const live = useRef({ span, beats, blocked, edit, clips, speak });
  live.current = { span, beats, blocked, edit, clips, speak };

  const setSpan = useCallback(async (next: ClipSpanTimes, stopped: Stopped) => {
    const k = live.current;
    setStop(stopNote(stopped));
    const base = asked.current ?? k.span;
    if (!base || same(next, base)) return false;
    if (k.blocked) {
      k.speak(k.blocked);
      return false;
    }
    asked.current = next;
    const ok = await k.edit.applyOps([{ op: "set_span", start: next.start, end: next.end }]);
    if (same(asked.current ?? next, next)) asked.current = null;
    if (ok) void live.current.clips.refetch(); // the bank's row shows the new length
    else setSpanFailed((n) => n + 1); // this op's refusal, if it was one, is read once its render lands
    return ok;
  }, []);

  // the engine's reason for refusing a span arrives with the render after the op: say it and show it. Read
  // once per failed set_span, so a failure that was no refusal leaves nothing behind for a later op's refusal.
  useEffect(() => {
    const reason = spanFailed ? live.current.edit.refused?.reason : null;
    if (!reason) return;
    setStop(reason);
    live.current.speak(reason);
  }, [spanFailed]);

  const move = useCallback(
    (edge: ClipEdge, dBeats: number) => {
      const base = asked.current ?? live.current.span;
      if (!base) return Promise.resolve(false);
      const r = moveHandle(edge, base, live.current.beats, dBeats);
      return setSpan({ start: r.start, end: r.end }, r.stopped);
    },
    [setSpan],
  );

  const recut = useCallback(() => {
    const k = live.current;
    if (k.blocked) return k.speak(k.blocked);
    setRecutting(true);
    setFailed(null);
    void k.edit.generate({ label: RECUT_LABEL }).then((ok) => {
      setRecutting(false);
      if (ok) live.current.speak("Re-cut this clip.");
      else setFailed("recut");
    });
  }, []);

  const retry = useCallback(() => {
    if (live.current.blocked) return live.current.speak(live.current.blocked);
    if (failed === "copy") copy();
    else if (failed === "recut") recut();
  }, [failed, copy, recut]);

  return { clip, span, bars, beats, downbeats, drops, dropT, making, recutting, stop, failed, retry, setSpan, move, recut };
}
