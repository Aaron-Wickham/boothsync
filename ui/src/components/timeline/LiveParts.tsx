/** The timeline screen's panels and transport that follow the playhead or the live jobs, so the screen itself doesn't. */
import { memo, useCallback } from "react";
import { usePlayhead, usePlayheadSelect, PlayheadStore } from "../../lib/playhead";
import { useJobStats } from "../../lib/jobs";
import TimelineSide from "../TimelineSide";
import DropsPanel from "../DropsPanel";
import { snapDownbeat } from "../../lib/songMapEdit";
import Transport from "../Transport";
import type { Grid } from "../../api/types";
import { useProjectJobs } from "../../lib/useProject";

/** The Drops panel with "Mark drop · {time}" at the downbeat under the playhead (re-rendered once a bar). */
export const DropsPanelHere = memo(function DropsPanelHere({ playhead, grid, ...rest }: Omit<React.ComponentProps<typeof DropsPanel>, "hereT"> & { playhead: PlayheadStore; grid: Grid | null }) {
  const select = useCallback((t: number) => (grid ? (snapDownbeat(grid, t)?.t ?? null) : null), [grid]);
  const hereT = usePlayheadSelect(playhead, select);
  return <DropsPanel {...rest} hereT={hereT} />;
});

/** The song map's panel: the one place on this screen that reads the jobs' live progress (the analysis' time left). */
export function SongMapSide(props: Omit<React.ComponentProps<typeof TimelineSide>, "etaMin">) {
  const jobs = useProjectJobs();
  const stats = useJobStats(jobs);
  const etaMin = props.job ? (stats.jobEta[props.job.id] ?? null) : null;
  return <TimelineSide {...props} etaMin={etaMin} />;
}

/** The transport with the playhead's timecode: renders per frame, so it stays small. */
export function TransportLive({ playhead, from, ...rest }: Omit<React.ComponentProps<typeof Transport>, "t"> & { playhead: PlayheadStore; /** what reads 0:00 */ from: number }) {
  const t = usePlayhead(playhead);
  return <Transport {...rest} t={t - from} />;
}
