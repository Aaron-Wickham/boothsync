import { useCallback, useEffect, useMemo, useState } from "react";
import { usePlayheadSelect, type PlayheadStore } from "./playhead";
import { foundList } from "./dropsWalk";
import type { EditSelection } from "./editSelection";
import type { TimelineStep } from "./timelineStep";
import type { SongMapEditing } from "./useSongMapEditing";

interface Inputs {
  step: TimelineStep;
  map: SongMapEditing;
  onClips: boolean;
  /** there is a map whose drops can be walked */
  walkable: boolean;
  selectShots: (sel: EditSelection | null) => void;
  playhead: PlayheadStore;
}

/** Which of the song map's panels shows beside the timeline, and the drop Cuts offers to watch. */
export function useDropsSide({ step, map, onClips, walkable, selectShots, playhead }: Inputs) {
  const { ms, setSelection } = map;
  const mapData = ms.data;
  // ---- the Drops step: the strip, the panel (a song or section selected shows the song map tools instead) ----
  const onDrops = step === "drops";
  const dropSelected = !!map.resolved && (map.resolved.kind === "drop" || map.resolved.kind === "possible");
  const songSelected = !!map.resolved && !dropSelected;
  // "Song map summary" (the panel's footer): today's summary in the Drops panel's place until Back to drops
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [summaryStep, setSummaryStep] = useState(step);
  if (summaryStep !== step) {
    // another step: the Drops panel is back in its place next time
    setSummaryStep(step);
    setSummaryOpen(false);
  }
  useEffect(() => {
    if (summaryOpen && dropSelected) setSummaryOpen(false); // a drop picked on the timeline: back to the walk
  }, [summaryOpen, dropSelected]);
  // the song map's side panel: the Drops step's own (a song, a section or the summary picked); on the other
  // steps only when something on the song map is picked, or the analysis needs attention, so their own panel stands alone
  const mapNeedsSide = ms.phase !== "ready" || ms.noBeats;
  // a clip's own page has no song rows to pick from, and says itself what it is waiting for
  const showSongMapSide = onDrops ? songSelected || summaryOpen : map.resolved != null && !onClips ? true : mapNeedsSide && ms.phase !== "loading";
  const clearSelection = useCallback(() => setSelection(null), [setSelection]);
  const closeCut = useCallback(() => selectShots(null), [selectShots]);
  const openSummary = useCallback(() => {
    setSelection(null);
    setSummaryOpen(true);
  }, [setSelection]);
  const backToDrops = useCallback(() => {
    setSelection(null);
    setSummaryOpen(false);
  }, [setSelection]);
  // ---- the Cuts, Motion, Export and Clips notes: where things stand, the first line of the step's panel ----
  // Watch Drop {k}: the next found drop at or after the playhead, else Drop 1 again (re-rendered only when k changes)
  const found = useMemo(() => (walkable && mapData ? foundList(mapData) : []), [walkable, mapData]);
  const watchSelect = useCallback(
    (x: number) => {
      if (step !== "cuts" || !found.length) return -1;
      const i = found.findIndex((d) => d.t >= x - 1e-6);
      return i >= 0 ? i : 0;
    },
    [step, found],
  );
  const watchK = usePlayheadSelect(playhead, watchSelect);
  const watchDrop = watchK >= 0 ? found[watchK] : null;

  return { onDrops, showSongMapSide, clearSelection, closeCut, openSummary, backToDrops, watchK, watchDrop };
}
