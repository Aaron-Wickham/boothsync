import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api/client";
import type { Fps, SyncResult } from "../api/types";
import { describeError } from "./errors";
import { movedText, queueBusy } from "./syncReview";
import type { Props as SyncInspectorProps } from "../components/SyncInspector";
import type { SyncAudition } from "./useSyncAudition";
import type { SyncView } from "./useSyncView";

interface Inputs {
  fps: Fps;
  stored: SyncResult["status"] | undefined;
  hasResult: boolean;
  /** nothing can change now: the engine is away, or a sync runs */
  locked: boolean;
  view: SyncView;
  audition: SyncAudition;
}

/** Sync check: what is decided about a recording (moved, looks right, undone, lined up, synced again) and what it says. */
export function useSyncDecisions(props: SyncInspectorProps, { fps, stored, hasResult, locked, view, audition }: Inputs) {
  const { project, camera, recording: rec, sync, queue, onNudge, refetch, upsertJob, onFixing } = props;
  const { mode, modeLabel, setLinedUp, setLineUp, setToolsOpen, setTypedOpen } = view;
  const { playingRef, setAgain } = audition;
  // ---- mutations -------------------------------------------------------------
  const [announce, setAnnounce] = useState("");
  const say = useCallback((text: string) => setAnnounce((cur) => (cur === text ? `${text}​` : text)), []);
  const lastMode = useRef(mode);
  useEffect(() => {
    if (lastMode.current === mode) return;
    lastMode.current = mode;
    say(`${modeLabel} view`);
  }, [mode, modeLabel, say]);
  const canNudge = !locked && hasResult;
  const nudge = useCallback(
    (delta: number) => {
      if (!canNudge || !sync) return;
      setLinedUp(false);
      onFixing(true); // a move made with the keys shows what it did
      onNudge(delta);
      say(`${camera.label}: ${movedText(sync.nudge_s + delta, fps)}`);
      if (playingRef.current) setAgain((n) => n + 1);
    },
    [canNudge, sync, onNudge, onFixing, say, camera.label, fps, setLinedUp, playingRef, setAgain],
  );
  const resetNudge = useCallback(() => {
    if (sync && Math.abs(sync.nudge_s) > 5e-7) nudge(-sync.nudge_s);
  }, [sync, nudge]);

  const busyQueue = queueBusy(queue);
  const [accepting, setAccepting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  /** Undone here: said until the next "Looks right". */
  const [undone, setUndone] = useState(false);
  /** The accept stopped being the last decision before Undo reached the engine. */
  const [undoGone, setUndoGone] = useState(false);
  const canAccept = stored === "needs_review" && !locked && !accepting && !busyQueue;
  const acceptingRef = useRef(false);
  const accept = useCallback(async () => {
    if (!canAccept || acceptingRef.current) return;
    acceptingRef.current = true;
    setAccepting(true);
    setActionError(null);
    try {
      await api.acceptSync(project.id, rec.id);
      await refetch();
      setLineUp(false);
      setTypedOpen(false);
      setLinedUp(false);
      setUndone(false);
      setUndoGone(false);
      setToolsOpen(false);
      onFixing(false);
      say(`${camera.label} is in time.`);
    } catch (e) {
      setActionError(describeError(e, "Couldn't save that. Try again."));
    } finally {
      acceptingRef.current = false;
      setAccepting(false);
    }
  }, [canAccept, project.id, rec.id, refetch, say, camera.label, onFixing, setLineUp, setLinedUp, setToolsOpen, setTypedOpen]);

  const [undoing, setUndoing] = useState(false);
  const undo = async () => {
    setUndoing(true);
    setActionError(null);
    try {
      await api.unacceptSync(project.id, rec.id);
      await refetch();
      setUndone(true);
      say(`${camera.label} needs a look again.`);
    } catch (e) {
      if (e instanceof ApiError && e.code === "not_undoable") {
        // something else was decided since: the stored result no longer offers Undo
        setUndoGone(true);
        await refetch().catch(() => null);
      } else setActionError(describeError(e, "Couldn't undo that. Try again.", { plainOnly: true }));
    } finally {
      setUndoing(false);
    }
  };

  const [confirmRerun, setConfirmRerun] = useState(false);
  const [rerunning, setRerunning] = useState(false);
  const [rerunError, setRerunError] = useState<string | null>(null);
  const hasNudge = !!sync && Math.abs(sync.nudge_s) > 5e-7;
  const rerun = async () => {
    setRerunning(true);
    setRerunError(null);
    try {
      upsertJob(await api.resyncOne(project.id, rec.id));
      setConfirmRerun(false);
      setUndone(false);
    } catch (e) {
      const msg = describeError(e, "Couldn't start the sync. Try again.");
      if (confirmRerun) setRerunError(msg);
      else setActionError(msg);
    } finally {
      setRerunning(false);
    }
  };
  const askRerun = () => (hasNudge || stored === "manual" ? setConfirmRerun(true) : void rerun());

  const saveManual = useCallback(
    async (offset: number) => {
      await api.setManualOffset(project.id, rec.id, offset);
      await refetch();
      setLineUp(false);
      setTypedOpen(false);
      setUndone(false);
      setLinedUp(true);
      onFixing(false);
      say(`${camera.label} lined up.`);
    },
    [project.id, rec.id, refetch, say, camera.label, onFixing, setLineUp, setLinedUp, setTypedOpen],
  );

  /** The button and its key: a sync that waits is accepted, a fine one closes the fix. */
  const looksRight = () => {
    if (stored === "needs_review") return void accept();
    setToolsOpen(false);
    onFixing(false);
  };

  return {
    announce, say, canNudge, nudge, resetNudge, busyQueue, accepting, canAccept, actionError, undone, undoGone, undoing, undo,
    confirmRerun, setConfirmRerun, rerunning, rerunError, setRerunError, rerun, askRerun, saveManual, looksRight,
  };
}
