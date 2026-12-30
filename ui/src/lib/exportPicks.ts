/**
 * What Export saves: the full video or not, and which clips. Kept for each project while the app is open; until
 * something is ticked it is what isn't saved yet, or the full video when all of it is.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Clip, ExportItem } from "../api/types";
import { bestFirst, exportableClips, savedAs } from "./clipsStep";
import type { Exports } from "./useExports";

export interface Picks {
  full: boolean;
  clips: Set<string>;
}

const kept = new Map<string, Picks>();

/** Not saved as a video yet, or changed since. */
export const unsaved = (c: Clip) => savedAs(c) !== "video";

export function firstPicks(videoDone: boolean, clips: Clip[]): Picks {
  const left = exportableClips(clips).filter(unsaved).map((c) => c.id);
  return { full: !videoDone || left.length === 0, clips: new Set(left) };
}

export interface PicksHook {
  full: boolean;
  /** the clips picked that can be saved, best first */
  clips: Clip[];
  setFull: (on: boolean) => void;
  setClips: (ids: string[]) => void;
  /** back to what isn't saved yet */
  reset: () => void;
}

export function usePicks(projectId: string, videoDone: boolean, clips: Clip[]): PicksHook {
  const [, redraw] = useState(0);
  const own = kept.get(projectId);
  const now = useMemo(() => own ?? firstPicks(videoDone, clips), [own, videoDone, clips]);
  const put = useCallback(
    (p: Picks | null) => {
      if (p) kept.set(projectId, p);
      else kept.delete(projectId);
      redraw((n) => n + 1);
    },
    [projectId],
  );
  const chosen = useMemo(() => exportableClips(clips).filter((c) => now.clips.has(c.id)).sort(bestFirst), [clips, now]);
  return {
    full: now.full,
    clips: chosen,
    setFull: (full) => put({ ...now, full }),
    setClips: (ids) => put({ ...now, clips: new Set(ids) }),
    reset: useCallback(() => put(null), [put]),
  };
}

// ---- the save under way ------------------------------------------------------------

/** the batch each project's Export shows, and those it was told to leave ("Save something else") */
const watched = new Map<string, string>();
const left = new Set<string>();

export interface SavingHook {
  /** in the order they are saved; empty: nothing to show */
  items: ExportItem[];
  watch: (batch: string) => void;
  leave: () => void;
}

const going = (i: ExportItem) => i.status === "running" || i.status === "waiting";

/** The videos put in line together on Export, while they are saved and after, until "Save something else". */
export function useSaving(projectId: string, exports: Pick<Exports, "items">): SavingHook {
  const [, redraw] = useState(0);
  const { items } = exports;
  const found = items.find((i) => i.project_id === projectId && i.batch && going(i) && !left.has(i.batch))?.batch ?? null;
  const batch = watched.get(projectId) ?? found;
  // one found under way (the app was opened again) stays on screen once it is done
  useEffect(() => {
    if (found && !watched.has(projectId)) watched.set(projectId, found);
  }, [found, projectId]);
  const mine = useMemo(() => {
    const all = batch ? items.filter((i) => i.batch === batch) : [];
    // the engine lists those in line first, then those that are over, newest first
    return [...all.filter((i) => !going(i)).reverse(), ...all.filter(going)];
  }, [items, batch]);
  // left with everything saved: the next visit starts from the choices again
  const over = useRef(false);
  over.current = mine.length > 0 && !mine.some(going);
  useEffect(
    () => () => {
      if (over.current) watched.delete(projectId);
    },
    [projectId],
  );
  const watch = useCallback((b: string) => {
    watched.set(projectId, b);
    redraw((n) => n + 1);
  }, [projectId]);
  const leave = useCallback(() => {
    const b = watched.get(projectId) ?? found;
    if (b) left.add(b);
    watched.delete(projectId);
    redraw((n) => n + 1);
  }, [projectId, found]);
  return { items: mine, watch, leave };
}

/** These clips and nothing else, chosen on Clips: Export opens with them ticked, past a save that is over. */
export function pickClips(projectId: string, ids: string[]): void {
  kept.set(projectId, { full: false, clips: new Set(ids) });
  watched.delete(projectId); // one still going is found again
}

/** Tests start with nothing remembered. */
export function forgetExportPicks(): void {
  kept.clear();
  watched.clear();
  left.clear();
}
