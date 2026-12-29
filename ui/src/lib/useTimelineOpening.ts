import { useContext, useEffect, useMemo, useRef } from "react";
import { LeftAtContext } from "./leftAt";
import { dropsUsable } from "../components/DropsPanel";
import { dropsProgress, dropsTodo } from "./dropsWalk";
import { useSetTimelineStatus } from "./timelineStatus";
import type { MapState } from "./songMap";
import type { TimelinePlayback } from "./useTimelinePlayback";

/** Where the playhead starts when a project opens, and where it was when he comes back to it. */
export function useOpeningPlace(projectId: string, musicStart: number | null, playback: TimelinePlayback) {
  const { clipOpen, playhead, seekTo } = playback;
  // A project opens where the music starts, not on the silence before it (two minutes of it on one real set):
  // once a project, and only while the playhead is still at the very start, so a seek of the user's own stands.
  const openedAt = useRef<string | null>(null);
  const leftAt = useContext(LeftAtContext);
  useEffect(() => {
    if (musicStart === null || openedAt.current === projectId) return;
    openedAt.current = projectId;
    if (playhead.get() !== 0 || clipOpen) return;
    const back = leftAt.get(projectId);
    if (back) seekTo(back);
    else if (musicStart > 1) seekTo(musicStart);
  }, [musicStart, projectId, playhead, seekTo, clipOpen, leftAt]);
  // back from Import or Sync: where the playhead was
  useEffect(() => () => void leftAt.set(projectId, playhead.get()), [projectId, playhead, leftAt]);
}

/** How far the drops are checked, told to the step bar too. */
export function useDropsStatus(ms: MapState, setStatus: ReturnType<typeof useSetTimelineStatus>) {
  const mapData = ms.data;
  // ---- Drops: the counts the strip and the step bar show (unknown until there is a map to walk) ----
  const walkable = dropsUsable(ms);
  const progress = useMemo(() => (walkable && mapData ? dropsProgress(mapData) : null), [walkable, mapData]);
  const dropsDone = progress?.done ?? null;
  const dropsLeft = progress ? dropsTodo(progress) : null;
  const dropsSaid = useRef(false);
  useEffect(() => {
    const known = dropsDone !== null && dropsLeft !== null;
    if (!known && !dropsSaid.current) return; // still loading: the engine's answer stands
    dropsSaid.current = known;
    setStatus({ dropsProgress: known ? { done: dropsDone, todo: dropsLeft } : undefined });
  }, [dropsDone, dropsLeft, setStatus]);
  return { walkable, progress };
}
