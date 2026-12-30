/**
 * What the timeline shows of the export: its view, the colors drawn over every preview, and the intro and outro (played as
 * the export makes them, shown, and dragged by their handles).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { fadePlan, previewView, type Edge, type FadePreview } from "./exportFades";
import { useFadePreview } from "./useFadePreview";
import { useEngineEvents } from "./engine";
import { useToast } from "../ui/Toast";
import { useColour } from "./colour";
import { liveColours, placeColours } from "./liveColour";
import { useExport } from "./useExport";
import { useSetTimelineStatus } from "./timelineStatus";
import type { TimelineStep } from "./timelineStep";
import { clampView } from "./timeline";
import type { Project, Shot } from "../api/types";
import type { TimelinePlayback } from "./useTimelinePlayback";

interface Inputs {
  project: Project;
  step: TimelineStep;
  /** the cuts on screen */
  shots: Shot[];
  /** the full set's cuts: a clip's colour follows them */
  setShots: Shot[];
  setStatus: ReturnType<typeof useSetTimelineStatus>;
  playback: TimelinePlayback;
}

export function useTimelineExport({ project, step, shots, setShots, setStatus, playback }: Inputs) {
  const { clock, applyT, applyView, live, pause, playhead, scrubThrottle, seekTo, stopPreview } = playback;
  // Export is done when the engine says the written project still matches the edit; the view is read
  // on load (for the ✓), on entering the step, and on changes only while on it or while the ✓ shows
  const exportHook = useExport(project.id, step === "export" || step === "colour");
  // the match and the look, drawn over every preview on this screen
  const colour = useColour(project.id, exportHook.view);
  const onColour = step === "colour";
  const coloured = useMemo(() => liveColours(project.id, colour.view, onColour), [project.id, colour.view, onColour]);
  const liveColour = useMemo(() => placeColours(coloured, shots, step === "export", setShots), [coloured, shots, step, setShots]);
  const exportDone = exportHook.view && (exportHook.view.done || exportHook.view.video_done || exportHook.view.editor_done);
  useEffect(() => {
    if (exportDone != null) setStatus({ exportDone });
  }, [exportDone, setStatus]);
  // ▶ Play the intro / outro: the engine's mix plays and, each frame, the paused playhead follows the
  // sound and the monitor fades with the picture's curve; Esc, a second click, Play, a scrub or
  // leaving the step stops it
  const exportPlan = useMemo(() => fadePlan(exportHook.view), [exportHook.view]);
  // any project change (a sync nudge, a recording placed) can change the mix: count them into the version
  // so ▶ Play the intro never replays a cached clip from before it
  const [projectChanges, setProjectChanges] = useState(0);
  useEngineEvents((e) => {
    if (e.type === "project_changed" && e.project_id === project.id) setProjectChanges((n) => n + 1);
  });
  const exportVersion = useMemo(() => {
    const v = exportHook.view;
    return v ? JSON.stringify([v.settings, v.effective, v.music, v.room_camera_id, projectChanges]) : "";
  }, [exportHook.view, projectChanges]);
  const toast = useToast();
  const preview = useFadePreview({
    projectId: project.id,
    plan: exportPlan,
    version: exportVersion,
    // the picture's opacity follows from the playhead (below), so only the playhead moves here
    onFrame: (x) => {
      clock.currentTime = x;
      applyT(clock.currentTime);
      scrubThrottle.call(clock.currentTime);
    },
    onStop: () => {
      scrubThrottle.cancel();
      seekTo(playhead.get()); // the cameras land on the exact frame
    },
    onError: (which) => {
      toast(`Couldn't play the ${which}. Try again.`);
    },
  });
  stopPreview.current = preview.stop;
  const previewStop = preview.stop;
  /** Hear it starts: whatever else plays stops */
  const hearAlone = useCallback(() => {
    previewStop();
    pause(false);
  }, [previewStop, pause]);
  useEffect(() => {
    if (step !== "export") previewStop();
  }, [step, previewStop]);
  const showFades = useCallback(
    (which: FadePreview) => {
      if (exportPlan) applyView(previewView(which, exportPlan));
    },
    [exportPlan, applyView],
  );
  const playFades = useCallback(
    (which: FadePreview) => {
      if (preview.playing !== which) {
        if (live.current.playing) pause(false);
        showFades(which);
      }
      preview.toggle(which);
    },
    [preview, pause, showFades, live],
  );
  const exportPatch = exportHook.patch;
  const moveHandle = useCallback((edge: Edge, s: number) => exportPatch(edge === "start" ? { lead_s: s } : { tail_s: s }), [exportPatch]);
  /** a handle keyed off screen: centre the view on it, same span */
  const revealHandle = useCallback(
    (x: number) => {
      const k = live.current;
      const half = (k.view.end - k.view.start) / 2;
      applyView(clampView({ start: x - half, end: x + half }, k.extent));
    },
    [applyView, live],
  );

  return { exportHook, colour, onColour, liveColour, exportPlan, exportVersion, preview, hearAlone, showFades, playFades, moveHandle, revealHandle };
}
