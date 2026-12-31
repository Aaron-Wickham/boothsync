/** Which camera is on air at a time, for the picture, the Color step's stage and a clip's upright monitor. */
import { useCallback, useMemo, useRef } from "react";
import { usePlayheadSelect } from "./playhead";
import { exportShots } from "./exportPicture";
import type { CamChipInfo } from "../components/Lane";
import { AFTER_SLATE, OUTSIDE_CLIP_SLATE, OUTSIDE_SLATE, programState, type ProgramState } from "../components/ProgramMonitor";
import type { VideoView } from "../components/Transport";
import { useColourStage } from "./useColourStage";
import type { StageCamera } from "../components/colour/Stage";
import { is360 } from "./sphere";
import { cameraColor, cameraNumber, cameraReuses, shotAt } from "./edit";
import { useFxPreview } from "./useProgramEffects";
import { activeBlock, type LaneInfo } from "./timeline";
import { activeKeyAt, parseActive } from "./programPicture";
import type { Project, Shot } from "../api/types";
import type { ColourHook } from "./colour";
import type { FadePlan } from "./exportFades";
import type { TimelineStep } from "./timelineStep";
import type { TimelinePlayback } from "./useTimelinePlayback";

/** Program mode lets these recordings play (audit U4): the one on air and the next cut's, this far ahead */
const NEXT_CUT_LEAD_S = 1;

interface Inputs {
  project: Project;
  step: TimelineStep;
  lanes: LaneInfo[];
  /** the cuts on screen */
  shots: Shot[];
  hasEdit: boolean;
  videoView: VideoView;
  exportPlan: FadePlan | null;
  onColour: boolean;
  colour: ColourHook;
  playback: TimelinePlayback;
}

export function useProgramView({ project, step, lanes, shots, hasEdit, videoView, exportPlan, onColour, colour, playback }: Inputs) {
  const { clipOpen, pausedText, playhead } = playback;
  // the program: recomputed on every clock tick (t) and seek, never from video events
  // on Export the program also shows what the export holds between a handle and the edit (lib/exportPicture)
  const exportBlocks = useMemo(() => lanes.flatMap((l) => l.blocks), [lanes]);
  const programShots = useMemo(
    () => (step === "export" ? exportShots(shots, exportBlocks, exportPlan) : shots),
    [step, shots, exportBlocks, exportPlan],
  );
  // the program is worked out where it is drawn (ProgramPicture), per playhead move; here only on demand
  const programLive = hasEdit && videoView === "program";
  const programAt = useCallback(
    (x: number) => {
      const s = programState(programShots, project, parseActive(activeKeyAt(lanes, x)), x);
      return clipOpen && (s.slate === OUTSIDE_SLATE || s.slate === AFTER_SLATE) ? { ...s, slate: OUTSIDE_CLIP_SLATE } : s;
    },
    [programShots, project, lanes, clipOpen],
  );
  // Colour: the camera being graded is large whatever the cuts say; on the whole set (or without cuts) the picture follows them
  const airNow = useCallback(() => (hasEdit ? programAt(playhead.get()).cameraId : null) ?? lanes.find((l) => activeBlock(l.blocks, playhead.get()))?.camera.id ?? lanes[0]?.camera.id ?? null, [hasEdit, programAt, playhead, lanes]);
  const colourStage = useColourStage(onColour, project.id, airNow);
  const gradedCam = colourStage.camera;
  const colourProgramAt = useCallback(
    (x: number): ProgramState => {
      if (gradedCam === null && hasEdit) return { ...programAt(x), caption: null };
      const there = parseActive(activeKeyAt(lanes, x));
      return { shot: null, cameraId: gradedCam ?? lanes.find((l) => there[l.camera.id])?.camera.id ?? lanes[0]?.camera.id ?? null, slate: null, caption: null };
    },
    [gradedCam, hasEdit, programAt, lanes],
  );
  const stageAir = useCallback((x: number) => colourProgramAt(x).cameraId, [colourProgramAt]);
  const stageCameras = useMemo<StageCamera[]>(
    () =>
      lanes.map(({ camera: c, blocks }) => ({ camera: c, blocks, n: cameraNumber(project.cameras, c.id), color: cameraColor(project.cameras, c.id), reuse: cameraReuses(project.cameras, c.id), colour: colour.view?.cameras.find((x) => x.camera_id === c.id) })),
    [lanes, project.cameras, colour.view],
  );
  // with a clip open the vertical monitor frames the shot on air: the screen re-renders at a cut, never per frame
  // so does the aiming of a 360 cut on Cuts
  const round = useMemo(() => project.cameras.some(is360), [project.cameras]);
  const airSelect = useCallback(
    (x: number) => {
      if (!programLive || (!clipOpen && !(step === "cuts" && round))) return null;
      const p = programAt(x);
      return p.cameraId ? p.shot : null;
    },
    [clipOpen, step, round, programLive, programAt],
  );
  const airShot = usePlayheadSelect(playhead, airSelect);
  const fxPreview = useFxPreview();
  const effectsOff = programLive && !fxPreview.on && shots.some((s) => s.effects.length > 0);
  pausedText.current = () => {
    const p = programLive ? programAt(playhead.get()) : null;
    return p?.caption ? `Paused on ${p.caption.label}, ${p.caption.role}.` : null;
  };
  // Program mode plays only the camera on air and the next cut's, a second ahead (audit U4); Cameras mode plays all
  const focusAt = useRef<(x: number) => ReadonlySet<string> | null>(() => null);
  focusAt.current = programLive && !onColour
    ? (x: number) => {
        const recs = new Set<string>();
        for (const at of [x, x + NEXT_CUT_LEAD_S]) {
          const sh = shotAt(programShots, at);
          if (!sh) continue;
          if (sh.recording_id) recs.add(sh.recording_id);
          const lane = sh.camera_id ? lanes.find((l) => l.camera.id === sh.camera_id) : undefined;
          const b = lane ? activeBlock(lane.blocks, at) : null;
          if (b) recs.add(b.recId);
        }
        return recs;
      }
    : () => null;

  const chips = useMemo<Record<string, CamChipInfo> | undefined>(() => {
    if (!hasEdit) return undefined;
    const out: Record<string, CamChipInfo> = {};
    for (const c of project.cameras) out[c.id] = { n: cameraNumber(project.cameras, c.id) ?? 0, color: cameraColor(project.cameras, c.id), reuse: cameraReuses(project.cameras, c.id) };
    return out;
  }, [hasEdit, project.cameras]);
  const blocksByCamera = useMemo(() => Object.fromEntries(lanes.map((l) => [l.camera.id, l.blocks])), [lanes]);

  return { programLive, programAt, focusAt, colourStage, colourProgramAt, stageAir, stageCameras, airShot, fxPreview, effectsOff, chips, blocksByCamera };
}
