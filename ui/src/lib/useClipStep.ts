/**
 * One clip open (spec §5.2): the clip, its span (as its edit says, else as the bank says) on the beat
 * grid, its first edit made by copying the set's cuts, the handles' and
 * Length buttons' moves (one `set_span` each, one undo step) and Re-cut this clip.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ApiError } from "../api/client";
import type { AnalysisData, Clip } from "../api/types";
import { barsBetween, gridTimes, lengthChoices, moveHandle, stopNote, type ClipEdge, type ClipSpanTimes, type Stopped } from "./clipHandles";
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
  /** the clip has just opened with this span (once per open): the screen brings the playhead into it */
  onOpen?: (span: ClipSpanTimes) => void;
}

export interface ClipStep {
  clip: Clip | null;
  span: ClipSpanTimes | null;
  bars: number | null;
  /** the lengths it can be, in bars */
  lengths: number[];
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
  /** making its first edit or Re-cut this clip failed (cleared by the next try) */
  failed: "copy" | "recut" | null;
  /** that failure's error while it is still the edit's latest; null once something else failed or the edit was read again */
  failError: ApiError | null;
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

export function useClipStep({ clipId, clips, edit, data, blocked, speak, onOpen }: Args): ClipStep {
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
  const lengths = useMemo(() => (span && bars !== null ? lengthChoices(span, beats, bars) : []), [span, beats, bars]);

  const [stop, setStop] = useState<string | null>(null);
  /** counts failed set_span requests: each one's refusal reason is read after its render */
  const [spanFailed, setSpanFailed] = useState(0);
  // each clip's own, by its id: a request can be answered after another clip has opened
  const [working, setWorking] = useState<Record<string, "copy" | "recut" | undefined>>({});
  const [failures, setFailures] = useState<Record<string, "copy" | "recut" | undefined>>({});
  const failed = (clipId && failures[clipId]) || null;
  // the error the edit had when this clip's copy or re-cut failed: a later one is another change's
  const own = useRef<{ clip: string; error: ApiError | null } | null>(null);
  if (!failed || !clipId) own.current = null;
  else if (own.current?.clip !== clipId) own.current = { clip: clipId, error: edit.error };
  const failError = own.current?.error && own.current.error === edit.error ? edit.error : null;
  useEffect(() => {
    setStop(null);
    // a failed re-cut is old news when its clip opens again; a clip still without its first cuts keeps its Try again
    if (clipId) setFailures((f) => (f[clipId] === "recut" ? { ...f, [clipId]: undefined } : f));
  }, [clipId]);

  // the first open of a clip without an edit makes it: the set's cuts copied over its span
  const made = useRef(new Set<string>());
  const noEdit = !!clipId && view?.status === "none" && !view.edit && (!view.clip || view.clip.id === clipId) && !edit.error && !blocked;
  const { generate } = edit;
  /** one clip's copy or re-cut: what it is doing and whether it failed are kept for that clip */
  const make = useCallback((id: string, what: "copy" | "recut", send: () => Promise<boolean>) => {
    setWorking((w) => ({ ...w, [id]: what }));
    setFailures((f) => ({ ...f, [id]: undefined }));
    return send().then((ok) => {
      setWorking((w) => ({ ...w, [id]: undefined }));
      if (!ok) setFailures((f) => ({ ...f, [id]: what }));
      return ok;
    });
  }, []);
  const copy = useCallback((id: string) => void make(id, "copy", () => generate({ copy: true })), [make, generate]);
  useEffect(() => {
    if (!noEdit || !clipId || made.current.has(clipId)) return;
    made.current.add(clipId); // once per clip: a failure waits for Try again
    copy(clipId);
  }, [noEdit, clipId, copy]);

  // once per open, as soon as the clip's span is known
  const opened = useRef<string | null>(null);
  const openLive = useRef(onOpen);
  openLive.current = onOpen;
  useEffect(() => {
    if (!clipId) {
      opened.current = null;
      return;
    }
    if (!span || opened.current === clipId) return;
    opened.current = clipId;
    openLive.current?.(span);
  }, [clipId, span]);

  // keys pressed before the engine answers build on the span asked for, not the one drawn
  const asked = useRef<{ clip: string | null; span: ClipSpanTimes } | null>(null);
  const live = useRef({ clipId, span, beats, blocked, edit, clips, speak });
  live.current = { clipId, span, beats, blocked, edit, clips, speak };
  /** the open clip's span as asked for, else as it is */
  const baseSpan = () => (asked.current?.clip === live.current.clipId ? asked.current.span : live.current.span);

  const setSpan = useCallback(async (next: ClipSpanTimes, stopped: Stopped) => {
    const k = live.current;
    setStop(stopNote(stopped));
    const base = baseSpan();
    if (!base || same(next, base)) return false;
    if (k.blocked) {
      k.speak(k.blocked);
      return false;
    }
    const mine = { clip: k.clipId, span: next };
    asked.current = mine;
    const ok = await k.edit.applyOps([{ op: "set_span", start: next.start, end: next.end }]);
    if (asked.current === mine) asked.current = null;
    if (ok) void live.current.clips.refetch(); // the bank's row shows the new length
    else if (live.current.clipId === mine.clip) setSpanFailed((n) => n + 1); // this op's refusal, if it was one, is read once its render lands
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
      const base = baseSpan();
      if (!base) return Promise.resolve(false);
      const r = moveHandle(edge, base, live.current.beats, dBeats);
      return setSpan({ start: r.start, end: r.end }, r.stopped);
    },
    [setSpan],
  );

  const recut = useCallback(() => {
    const k = live.current;
    if (k.blocked) return k.speak(k.blocked);
    const id = k.clipId;
    if (!id) return;
    void make(id, "recut", () => k.edit.generate({ label: RECUT_LABEL })).then((ok) => {
      if (ok && live.current.clipId === id) live.current.speak("Re-cut this clip.");
    });
  }, [make]);

  const retry = useCallback(() => {
    if (live.current.blocked) return live.current.speak(live.current.blocked);
    if (failed === "copy" && clipId) copy(clipId);
    else if (failed === "recut") recut();
  }, [failed, clipId, copy, recut]);

  const doing = clipId ? working[clipId] : undefined;
  const making = doing === "copy";
  const recutting = doing === "recut";
  return { clip, span, bars, lengths, beats, downbeats, drops, dropT, making, recutting, stop, failed, failError, retry, setSpan, move, recut };
}
