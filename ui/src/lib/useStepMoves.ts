import { useCallback, useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import type { EditSelection } from "./editSelection";
import type { TimelineStep } from "./timelineStep";
import type { SongMapEditing } from "./useSongMapEditing";

/** Moving between the steps: what is picked on one is dropped on the next, and ⇧C goes to Clips and back. */
export function useStepMoves(projectId: string, step: TimelineStep, map: SongMapEditing, setEditSel: (sel: EditSelection | null) => void) {
  const { setSelection } = map;
  const navigate = useNavigate();
  /** the last of Drops / Cuts / Motion shown: where ⇧C from Clips goes back to (never Export: it edits nothing) */
  const lastEditStep = useRef<Exclude<TimelineStep, "clips" | "export">>("drops");
  if (step !== "clips" && step !== "export") lastEditStep.current = step;
  const stepRef = useRef(step);
  stepRef.current = step;
  // a drop picked on Drops stays there: leaving the step clears it, so the next step's panel stands alone
  // (a fresh click on the Song map lane still opens its details, without an accent of its own)
  const leftStep = useRef(step);
  useEffect(() => {
    const from = leftStep.current;
    leftStep.current = step;
    if (from === "drops" && step !== "drops") {
      const k = map.resolved?.kind;
      if (k === "drop" || k === "possible") setSelection(null);
    }
    // Colour and Export aren't about one cut: one picked on Cuts or Motion would take half their panel
    if (from !== step && (step === "export" || step === "colour")) setEditSel(null);
    // only on a step change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);
  /** Go to Clips (⇧C, a clip shown), or back to the step you were on (else Drops). */
  const goClips = useCallback(
    (clips: boolean) => {
      const want = clips ? "clips" : lastEditStep.current;
      if (want !== stepRef.current) navigate(`/p/${projectId}/${want}`, { replace: true });
    },
    [navigate, projectId],
  );
  return { navigate, goClips };
}
