import { memo, useCallback, useMemo } from "react";
import { usePlayhead, usePlayheadSelect, PlayheadStore } from "../../lib/playhead";
import { VerticalWindow } from "../clips/VerticalWindow";
import { effectFrame } from "../../lib/effects";
import type { ProgramState } from "../ProgramMonitor";
import { foundList } from "../../lib/dropsWalk";
import VideoGrid from "../VideoGrid";
import type { AnalysisData, Shot } from "../../api/types";
import type { MonitorView } from "../../lib/useVerticalMonitor";
import { type FrameFn, useProgramEffects } from "../../lib/useProgramEffects";
import { beatPeriod, songAt, songName } from "../../lib/songMap";
import { activeKeyAt, parseActive, sameProgram } from "../../lib/programPicture";

// ---- the parts that read the playhead (audit U1): each renders per playhead move, the screen does not ----

type GridProps = React.ComponentProps<typeof VideoGrid>;

/**
 * The picture: works out which recording each camera shows and, in Program mode, the camera on air, from the
 * playhead; re-renders only when one of those changes (or, while the Export step fades it, per frame).
 */
export const ProgramPicture = memo(function ProgramPicture({
  playhead,
  programAt,
  fxOn,
  frame,
  opacityAt,
  ...grid
}: Omit<GridProps, "active" | "program" | "opacity"> & {
  playhead: PlayheadStore;
  /** the program at a time; null outside Program mode */
  programAt: ((t: number) => ProgramState) | null;
  /** effects drawn on the on-air tile */
  fxOn: boolean;
  frame: FrameFn | null;
  /** the picture's opacity at a time while the Export step fades it (null: full) */
  opacityAt: ((t: number) => number | null) | null;
}) {
  const { lanes, fx } = grid;
  const activeSelect = useCallback((t: number) => activeKeyAt(lanes, t), [lanes]);
  const activeKey = usePlayheadSelect(playhead, activeSelect);
  const active = useMemo(() => parseActive(activeKey), [activeKey]);
  const programSelect = useCallback((t: number) => (programAt ? programAt(t) : null), [programAt]);
  const program = usePlayheadSelect(playhead, programSelect, sameProgram);
  const fadeSelect = useCallback((t: number) => (opacityAt ? opacityAt(t) : null), [opacityAt]);
  const opacity = usePlayheadSelect(playhead, fadeSelect);
  useProgramEffects(fx!, fxOn, program, playhead.get(), frame);
  return <VideoGrid {...grid} active={active} program={program} opacity={opacity} />;
});

/** Over the video on Drops while playing: the next drop coming up, counted down in bars, so you know when to listen. */
export function DropCountdown({ playhead, data }: { playhead: PlayheadStore; data: AnalysisData }) {
  const list = useMemo(() => foundList(data), [data]);
  const bar = 4 * beatPeriod(data.grid);
  // the words change once a bar: the countdown re-renders then, not per frame
  const select = useCallback(
    (t: number) => {
      const i = list.findIndex((d) => d.t > t - 2 * bar);
      const d = list[i];
      if (!d || d.t - t > 4 * bar) return null;
      const s = songAt(data, d.t);
      const bars = Math.ceil((d.t - t) / bar);
      return `${i}|${bars}|${s ? songName(s.song, s.index) : ""}`; // the name last: it can hold a "|" itself
    },
    [list, bar, data],
  );
  const key = usePlayheadSelect(playhead, select);
  if (key === null) return null;
  const [i, barsText, ...rest] = key.split("|");
  const name = rest.join("|");
  const bars = Number(barsText);
  return (
    <div className="drop-countdown" aria-hidden="true">
      {`Drop ${Number(i) + 1}${name ? ` · ${name}` : ""}`}
      <span className="muted">{bars > 0 ? ` · hits in ${bars} ${bars === 1 ? "bar" : "bars"}` : " · now"}</span>
    </div>
  );
}

/** A clip's 9:16 window over the program: it follows the playhead (and the person followed) every frame. */
export function ClipWindow({
  playhead,
  monitorAt,
  zoomShot,
  ...rest
}: Omit<React.ComponentProps<typeof VerticalWindow>, "view"> & {
  playhead: PlayheadStore;
  monitorAt: (t: number, zoom: number) => MonitorView | null;
  /** the on-air shot whose Motion zoom the window follows (null: Effects in preview off) */
  zoomShot: Shot | null;
}) {
  const t = usePlayhead(playhead);
  const view = monitorAt(t, zoomShot ? effectFrame(zoomShot, t).scale : 1);
  return view ? <VerticalWindow view={view} {...rest} /> : null;
}
