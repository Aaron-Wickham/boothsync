import { SCREEN_ACTIONS, useMenuHandler } from "../lib/appMenu";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePlayheadSelect } from "../lib/playhead";
import { EmptyState } from "../ui/EmptyState";
import { Link } from "react-router-dom";
import { api, colourApi } from "../api/client";
import { EditPanel, UnlockDialog } from "../components/EditControls";
import EditLane, { EditLaneHead, editLaneNote } from "../components/EditLane";
import { CheckLane, CheckLaneHead, ChecksButton, ChecksPanel, type CheckAct } from "../components/Checks";
import LightLane, { LightLaneHead } from "../components/LightLane";
import MotionLane from "../components/MotionLane";
import ShotInspector from "../components/ShotInspector";
import { CutsPanel } from "../components/CutsPanel";
import { MotionPanel } from "../components/MotionPanel";
import { ExportScreen } from "../components/ExportScreen";
import type { MusicEdges } from "../components/ExportRows";
import { pictureOpacity } from "../lib/exportFades";
import { useLadderLevel } from "../lib/useLadderLevel";
import { customMarks, motionMarks, whyText } from "../lib/ladder";
import { useMotionPreset } from "../lib/useMotionCatalogue";
import { useAsk } from "../components/cuts/Ask";
import { askResetMix } from "../components/cuts/levels";

const NO_MAP = { songs: [], parts: [], drops: [] };
/** The Motion step's first line: which Motion the set has. */
const motionStatus = (p: { id: string; name: string; builtin?: boolean } | null) =>
  !p ? "Zooms, bigger on drops" : p.id === "still" ? "No motion on your cuts" : p.id === "custom" ? "Your own motion" : `${p.name}${p.builtin === false ? "" : " motion"}`;

import { ClipHead } from "../components/clips/ClipHead";
import { ClipsGallery } from "../components/clips/ClipsGallery";
import { ClipPanel } from "../components/clips/ClipPanel";
import ClipHandles from "../components/clips/ClipHandles";
import { useClipStep } from "../lib/useClipStep";
import { LookPreview } from "../components/cuts/LookPreview";
import { useFraming } from "../lib/useFraming";
import { changeAuto } from "../lib/autoGrade";
import { useAiSteps } from "../lib/useAiSteps";
import { useChecks } from "../lib/useChecks";
import { useFlatColour } from "../lib/useFlatColour";
import { dropOwnFile } from "../lib/ownFile";
import { shotSelection } from "../lib/editSelection";
import type { Check } from "../lib/checks";
import { couldnt, SettingStepsContext, useSettingHistory } from "../lib/settingSteps";
import { FramingSection } from "../components/clips/FramingSection";
import { useVerticalMonitor } from "../lib/useVerticalMonitor";
import { AimOver } from "../components/AimOver";
import { AimSection } from "../components/cuts/AimSection";
import { useCutAim } from "../lib/useCutAim";
import { AimContext } from "../lib/useFollows";
import { cameraZoomMap } from "../lib/cameraZoom";
import { StepTour } from "../components/StepTour";
import { useSaveDefaults } from "../lib/useSaveDefaults";
import { PanelMenu, type MenuItem } from "../components/SongMapActions";
import { DropLines, SongMapHead, SongMapStrip } from "../components/SongMap";
import { useSongMapUi } from "../components/useSongMapUi";
import Timeline, { type MasterState } from "../components/Timeline";
import { sidePrimary } from "../components/TimelineSide";
import { DropsTour } from "../components/DropsPanel";
import { foundList } from "../lib/dropsWalk";
import { edits, PAUSED, type Edit } from "../lib/songMapEdit";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { NextStepButton } from "../shell/NextStep";
import { Panel, StepNote } from "../ui/Panel";
import { Switch } from "../ui/Switch";
import { WaitingSync } from "../components/IssueList";
import { type VideoView } from "../components/Transport";
import RoomAudition from "../components/RoomAudition";
import { useRoomRow } from "../lib/useRoomSound";
import { ResetRows, ShowSwitches } from "../components/TransportExtras";
import { LayoutChoices, VideoRail } from "../components/Workspace";
import { EdgeDragContext } from "../lib/edgeDrag";
import { cameraGroup, CHECK_PX, FOLDED_PX, isFolded, RULER_PX, rowsShown, scaleToSlider, sliderToScale } from "../lib/laneSizes";
import { useWorkspaceLayout } from "../lib/useWorkspaceLayout";
import { useSongMapEditing } from "../lib/useSongMapEditing";
import { ColourPanel } from "../components/colour/ColourPanel";
import { ClippingSwitch, StageBar, StageCameras, StageOver, StageScopes } from "../components/colour/Stage";
import { ColourClockContext, LiveColourContext } from "../lib/liveColour";
import { failedSyncTargets } from "../lib/attention";
import { cameraColor, shotAt } from "../lib/edit";
import { coverageFraction, footageIn, placedBlocks } from "../lib/editPanel";
import type { Clip, EditRange, LogProfileId, Shot } from "../api/types";
import { useEditActions } from "../lib/useEditActions";
import { type EditSelection } from "../lib/editSelection";
import { ENGINE_DOWN, specFor } from "../lib/clipBank";
import { clipsStepDone, exportableClips } from "../lib/clipsStep";
import { pickClips } from "../lib/exportPicks";
import { beatPeriod, COPY } from "../lib/songMap";
import { useSetTimelineStatus } from "../lib/timelineStatus";
import { type TimelineStep } from "../lib/timelineStep";
import { stepRows } from "../lib/stepRows";
import { summaryCounts } from "../lib/syncReview";
import { NO_BEATS, SNAP_KEY, snapAt } from "../lib/snap";
import { readStored, writeNow } from "../lib/storage";
import { DEFAULT_FPS } from "../lib/timecode";
import { cameraCountKey, coverageEdges, gateText, laneData, panBy, sliderToSpan, spanToSlider, timelineExtent, type View } from "../lib/timeline";
import { musicOfflineText } from "../lib/missing";
import { useMasterPeaks } from "../lib/useMasterPeaks";
import { useProjectCore } from "../lib/useProject";
import { ClipWindow, DropCountdown, ProgramPicture } from "../components/timeline/PictureParts";
import { DropsPanelHere, SongMapSide, TransportLive } from "../components/timeline/LiveParts";
import { useTimelinePlayback } from "../lib/useTimelinePlayback";
import { useTimelineExport } from "../lib/useTimelineExport";
import { useProgramView } from "../lib/useProgramView";
import { useDropsStatus, useOpeningPlace } from "../lib/useTimelineOpening";
import { useStepMoves } from "../lib/useStepMoves";
import { useClipSelection } from "../lib/useClipSelection";
import { useCutEdges, useHeldEdges } from "../lib/useCutEdges";
import { useTimelineHistory } from "../lib/useTimelineHistory";
import { useTimelineKeys } from "../lib/useTimelineKeys";
import { useDropsSide } from "../lib/useDropsSide";
import { useTimelineShows } from "../lib/useTimelineShows";
import { useSectionExtras } from "../components/timeline/useSectionExtras";
import { useWorkspaceCells } from "../components/timeline/useWorkspaceCells";
import { VideoDivider } from "../components/timeline/VideoDivider";
import { NothingYet } from "../components/timeline/NothingYet";
import { ShotMenus, useShotMenu } from "../components/timeline/ShotMenus";

const NO_SHOTS: never[] = [];
const NO_SPANS: [number, number][] = [];

const viewKey = (projectId: string) => `boothsync:view:${projectId}`;
/** The remembered Program / Cameras choice of a project, null when there is none (or storage is unavailable). */
function readViewPref(projectId: string): VideoView | null {
  try {
    const v = localStorage.getItem(viewKey(projectId));
    return v === "program" || v === "cameras" ? v : null;
  } catch {
    return null;
  }
}
function writeViewPref(projectId: string, v: VideoView) {
  try {
    localStorage.setItem(viewKey(projectId), v);
  } catch {
    /* storage unavailable: the choice lasts for this visit */
  }
}

/** P with a clip open: the monitor stays vertical */
export const CLIP_VIEW_NOTE = "With a clip open the picture stays upright. Go to Cuts to see every camera.";
/** Fit: the clip shows all of the picture */
const NOTHING_TO_FRAME = "All of the picture shows, so there's nothing to frame.";
/** the Framing section's note while the monitor shows no picture to drag */
const FRAMING_HINT = "Drag the picture, or use the arrows. Set once per camera; nudge single cuts from the cut.";

/** The one Timeline screen; `step` is the route it is shown under (Drops, Cuts, Motion, Color, Clips or Export). */
export default function TimelineScreen({ step }: { step: TimelineStep }) {
  // the project without job progress (audit U2): only the song map's progress bar reads the live jobs, below
  const { project, jobs, readOnly, offline } = useProjectCore();
  // the workspace: panel width, picture height, folded panels, which side (one layout for every step)
  const ws = useWorkspaceLayout();
  const fps = project.settings.fps ?? DEFAULT_FPS;
  // each camera's Motion zoom (Full / Half / Off): the Motion row and panel read it
  const camZoom = useMemo(() => cameraZoomMap(project.cameras), [project.cameras]);
  const frame = fps.den / fps.num;
  const lanes = useMemo(() => laneData(project, jobs), [project, jobs]);
  const masterDuration = project.master_audio?.duration_s ?? 0;
  const master: MasterState = !project.master_audio ? "unset" : project.master_offline ? "offline" : "ok";
  // an event's set is as long as its piece of the music: its cameras filmed the whole night
  // by value: lanes are recomputed on every job event, and a new extent object must not move the clock
  const rawExtent = timelineExtent(masterDuration, project.from_event ? [] : lanes);
  const extent = useMemo<View>(() => ({ start: rawExtent.start, end: rawExtent.end }), [rawExtent.start, rawExtent.end]);
  const outputAspect = project.settings.width / project.settings.height || 16 / 9;
  const gate = useMemo(() => {
    const counts = summaryCounts(project, jobs);
    return gateText({ needs_review: counts.needs_review, manual_required: counts.manual_required, failed: failedSyncTargets(jobs).size });
  }, [project, jobs]);

  useEffect(() => {
    try {
      sessionStorage.setItem(cameraCountKey(project.id), String(lanes.length));
    } catch {
      /* storage unavailable: the skeleton falls back to its default */
    }
  }, [project.id, lanes.length]);

  // ---- the clock, the playhead, the view, seeking and playing; and the open clip they work inside ----
  const playback = useTimelinePlayback({ project, step, lanes, extent, master, masterDuration, offline, fps, frame, focus: (x) => focusAt.current(x) });
  const {
    clock, playhead, playing, playBlocked, loadError, playError, masterBuffering, spoken, speak, audioRef, events, fx,
    clipOpen, openClipId, setEdit, clipEdit, clipsHook, clipGone, openStart, openEnd, range, clockFrom, clipPlay, phoneGuide, setPhoneGuide,
    widthPx, setWidthPx, view, minS, live, following, applyView, setFollow, zoomAround, zoomAtPlayhead, pan, fit, followNow,
    setGain, seekTo, play, pause, toggle, onScrub, dragGuide, laneSizes, onEdgeDrag, retryLoad,
  } = playback;

  // ---- grid ----
  const [selectedCam, setSelectedCam] = useState<string | null>(null);
  const [maximised, setMaximised] = useState<string | null>(null);
  const toggleMax = useCallback((id: string) => setMaximised((m) => (m === id ? null : id)), []);

  // ---- the cut: the edit, the Program / Cameras view and the selection on the EDIT lane ----
  // with a clip open (Clips, /p/:id/clips/:clipId) its own edit feeds the Cuts and Motion rows, the panels and the verbs
  // (read at the top, where the view needs the clip's span)
  const edit = clipOpen ? clipEdit : setEdit;
  const editView = edit.view;
  // what Keep sharp leaves of each camera's zoom, for the Motion row
  const sharpCaps = useMemo(() => {
    if (!editView?.motion || editView.effects.keep_sharp === false) return null;
    return Object.fromEntries(editView.motion.cameras.flatMap((c) => (c.sharp_zoom_pct === null ? [] : [[c.id, Math.max(0, c.sharp_zoom_pct) / 100]])));
  }, [editView]);
  const motionPreset = useMotionPreset(editView);
  const shots = useMemo(() => editView?.edit?.shots ?? NO_SHOTS, [editView]);
  const setShots = useMemo(() => setEdit.view?.edit?.shots ?? NO_SHOTS, [setEdit.view]);
  const clipShots = useMemo(() => clipEdit.view?.edit?.shots ?? NO_SHOTS, [clipEdit.view]);
  const hasEdit = master !== "unset" && lanes.length > 0 && !!editView?.edit;
  const setHasEdit = master !== "unset" && lanes.length > 0 && !!setEdit.view?.edit;
  // the step bar ticks Cuts and Motion once the set's edit exists; until it has loaded it is not known
  // the stable setter only: writing the status never re-renders this screen
  const setStatus = useSetTimelineStatus();
  const editKnown = setEdit.view != null;
  useEffect(() => {
    if (editKnown) setStatus({ hasEdit: setHasEdit });
  }, [editKnown, setHasEdit, setStatus]);
  const { exportHook, colour, onColour, liveColour, exportPlan, exportVersion, preview, hearAlone, playFades, moveHandle, revealHandle } = useTimelineExport({ project, step, shots, setShots, setStatus, playback });
  /** Play / Pause, by the button or Space: an end being watched is stopped, never swapped for the whole set */
  const watching = preview.playing;
  const stopWatching = preview.stop;
  const playPause = useCallback(() => (watching ? stopWatching() : toggle()), [watching, stopWatching, toggle]);
  /**
   * The selection on the EDIT lane: one shot or a range of whole shots, by time (lib/editSelection).
   * Task 9 reads it for the shot / range inspector and the ⇧L, ⇧R and 1–9 keys.
   */
  const [editSel, setEditSel] = useState<EditSelection | null>(null);
  const [pref, setPref] = useState<{ id: string; v: VideoView | null }>(() => ({ id: project.id, v: readViewPref(project.id) }));
  if (pref.id !== project.id) setPref({ id: project.id, v: readViewPref(project.id) }); // another project: read its choice once
  const stored = pref.id === project.id ? pref.v : null;
  // a clip open turns the monitor vertical and Export shows the finished picture (both Program); the stored choice comes back after
  const videoView: VideoView = hasEdit ? (clipOpen || step === "export" ? "program" : (stored ?? "program")) : "cameras";
  useEffect(() => {
    // the first edit switches to Program, once; after that the choice is the user's
    // (a late effect never overwrites a choice made meanwhile: re-check storage and the latest state)
    if (hasEdit && stored === null && readViewPref(project.id) === null) {
      writeViewPref(project.id, "program");
      setPref((p) => (p.id === project.id && p.v === null ? { id: project.id, v: "program" } : p));
    }
  }, [hasEdit, stored, project.id]);
  const setVideoView = useCallback(
    (v: VideoView) => {
      writeViewPref(project.id, v);
      setPref({ id: project.id, v });
    },
    [project.id],
  );

  const { programLive, programAt, focusAt, colourStage, colourProgramAt, stageAir, stageCameras, airShot, fxPreview, effectsOff, chips, blocksByCamera } = useProgramView({
    project, step, lanes, shots, hasEdit, videoView, exportPlan, onColour, colour, playback,
  });

  // ---- song map: analysis, state, selection, edits and their keys (lib/useSongMapEditing) ----
  const nextCheck = useRef<() => boolean>(() => false);
  const map = useSongMapEditing({
    nextCheck: () => step !== "drops" && nextCheck.current(),
    project, engineLost: readOnly, masterSet: master !== "unset", seekTo, play, now: playhead.get, playing: () => live.current.playing, playhead,
  });

  const { ms, setSelection } = map;
  const mapData = ms.data;
  useOpeningPlace(project.id, project.from_event?.zero_s ?? mapData?.grid_stats?.music_start ?? null, playback);
  const { walkable, progress } = useDropsStatus(ms, setStatus);
  // the song map and the EDIT lane share the side panel: choosing in one clears the other
  const selectShots = useCallback(
    (sel: EditSelection | null) => {
      setEditSel(sel);
      if (sel) setSelection(null);
    },
    [setSelection],
  );
  useEffect(() => {
    if (map.selection) setEditSel(null);
  }, [map.selection]);

  // auto-follow is suspended for the whole drag and comes back on release; playback never pauses
  const followBeforeDrag = useRef<boolean | null>(null);
  const onDragActive = useCallback(
    (on: boolean) => {
      if (on) {
        followBeforeDrag.current = live.current.following;
        setFollow(false);
      } else if (followBeforeDrag.current !== null) {
        setFollow(followBeforeDrag.current);
        followBeforeDrag.current = null;
      }
    },
    [setFollow, live],
  );
  const panView = useCallback((dt: number) => applyView(panBy(live.current.view, dt, live.current.extent)), [applyView, live]);
  const now = playhead.get;

  // ---- the clip bank: the list, Add as clip, the Clips step (UX spec e, f, g) ----
  const onClips = step === "clips";
  /** the Clips page itself: no timeline and no picture, just the cards */
  const galleryOn = onClips && !openClipId && master !== "unset" && lanes.length > 0;
  const [addingClip, setAddingClip] = useState(false);
  useEffect(() => {
    if (galleryOn) pause();
    else setAddingClip(false);
  }, [galleryOn, pause]);
  // the step bar ticks Clips once every clip is exported since it last changed (unknown until the bank is read)
  const clipsDone = clipsHook.status === "ready" ? clipsStepDone(clipsHook.clips) : undefined;
  useEffect(() => {
    if (clipsDone !== undefined) setStatus({ clipsDone });
  }, [clipsDone, setStatus]);
  const { navigate, goClips } = useStepMoves(project.id, step, map, setEditSel);
  const { clipBank, clipUi, clipFocus, setClipFocus, pendingFocus, setPendingFocus, showInSet } = useClipSelection({
    projectId: project.id, map, shots, hasEdit, editSel, selectShots, readOnly, frame, navigate, goClips, playback,
  });

  // ---- one undo history over the song map, the edit and the clip bank, in time order (UX spec Ruling 7) ----
  const analysisBrief = useMemo(() => ({ phase: map.ms.phase, pct: map.ms.pct }), [map.ms.phase, map.ms.pct]);
  const onCutsStep = step === "cuts";
  /** the Cuts row's own tools (edges, why, ⌥← ⌥→): on Cuts, and on a clip's own cuts */
  const cutsHere = onCutsStep || clipOpen;
  // one set of verbs per edit: what each holds (a failure, the cuts set by hand) belongs to its own edit
  const setActions = useEditActions({ edit: setEdit, project, shots: setShots, engineLost: readOnly, analysis: analysisBrief, speak, data: mapData });
  const clipActions = useEditActions({ edit: clipEdit, clipId: clipOpen ? openClipId : null, project, shots: clipShots, engineLost: readOnly, analysis: analysisBrief, speak, data: mapData });
  const actions = clipOpen ? clipActions : setActions;
  // The first cut makes itself, once a project a session: arriving at "No cuts yet" and a button in a side panel was
  // the worst first minute. Not on Drops, where every answer would make the new cut out of date. If it fails, the
  // panel's own Generate edit and its error stand as before.
  const autoCut = useRef<string | null>(null);
  const setView = setEdit.view;
  const { generate: generateSet, blocked: setBlocked, generating: setGenerating } = setActions;
  useEffect(() => {
    // a saved edit that can't be read is not "no edit yet": that one is the user's call
    if (step === "drops" || !setView || setView.edit || setView.status !== "none" || setView.warning) return;
    if (autoCut.current === project.id || setBlocked || setGenerating) return;
    autoCut.current = project.id;
    generateSet();
  }, [step, setView, project.id, setBlocked, setGenerating, generateSet]);
  // each camera's framing is changed only with a clip open: read it, and join its undo steps to the history, only then
  const framing = useFraming(project.id, clipOpen);
  // the settings the panels save outside the edit (cameras' motion, colour, mic distance, crowd): undone like the rest
  const settings = useSettingHistory(project.id, (dir, label, gone) => speak(couldnt(dir, label, gone)));
  const { save: saveSetting, change: changeSetting } = settings;
  const settingSteps = useMemo(() => ({ save: saveSetting, change: changeSetting }), [saveSetting, changeSetting]);
  useAiSteps(project.id, changeSetting);
  // ---- everything the app is unsure about, in one list (lib/checks) ----
  const flat = useFlatColour(project.id, colour);
  const ownFiles = useMemo(() => new Set(colour.view?.cameras.filter((c) => c.own_file).map((c) => c.camera_id)), [colour.view]);
  const checks = useChecks({
    project, on: master !== "unset" && lanes.length > 0, data: ms.dim ? null : (mapData ?? null), edit: setEdit.view, flat, ownFiles, lanes, steps: settingSteps, playhead, seekTo, editMap: map.edit, speak,
  });
  const { setShown: showChecks, pick: pickCheck } = checks;
  nextCheck.current = checks.next;
  // a song, a drop or a cut picked: its own panel takes the place of the list
  useEffect(() => {
    if (map.selection || editSel) showChecks(false);
  }, [map.selection, editSel, showChecks]);
  const { setAuto: setGrading } = colour;
  const moveLight = async (start: number, to: number | null) => {
    setGrading("light");
    const why = await changeAuto(colour, settingSteps, to === null ? "Join the light" : "Move the light", (id) => colourApi.moveLight(id, start, to), "Couldn't change the light. Try again.");
    setGrading(null);
    if (why) speak(why);
  };
  // a clip opens with the playhead in it (the vertical monitor shows the clip, not "Outside the edit"); once per open, so later seeks stand
  const playheadIntoClip = useCallback(
    (span: { start: number; end: number }) => {
      const now = playhead.get();
      if (now < span.start || now >= span.end) seekTo(span.start);
    },
    [seekTo, playhead],
  );
  const clipStep = useClipStep({ clipId: clipOpen ? openClipId : null, clips: clipsHook, edit: clipEdit, data: mapData ?? null, blocked: clipActions.blocked, speak, onOpen: playheadIntoClip });
  const held = useHeldEdges({ actions, edit, shots, editSel, setEditSel, clipOpen, openClipId });
  const { shotsNow, heldEdges, motionFailed } = held;
  const history = useTimelineHistory({ map, exportHook, framing, settings, setActions, clipActions, readOnly, playback });
  const mapUi = useSongMapUi(map, { onDragActive, onPan: panView, now, engineLost: readOnly, history, clip: clipUi, quiet: step !== "drops" });

  // ---- keys ----
  const edges = useMemo(() => coverageEdges(lanes, masterDuration), [lanes, masterDuration]);
  /** the range ⇧R, Re-cut selection and the inspectors act on: shots, a part or a range of parts */
  // a clip open: the full set's songs and drops are out of it
  const sel = clipOpen ? null : map.resolved;
  const tStart = editSel ? editSel.start : sel?.kind === "part" ? sel.part.start : sel?.kind === "range" ? sel.start : null;
  const tEnd = editSel ? editSel.end : sel?.kind === "part" ? sel.part.end : sel?.kind === "range" ? sel.end : null;
  const target = useMemo<EditRange | null>(() => (tStart !== null && tEnd !== null ? { start: tStart, end: tEnd } : null), [tStart, tEnd]);
  const toggleView = useCallback(
    () => (clipOpen ? speak(CLIP_VIEW_NOTE) : setVideoView(videoView === "program" ? "cameras" : "program")),
    [setVideoView, videoView, clipOpen, speak],
  );
  // ⇧E: Effects in preview (app-wide, not undoable)
  const toggleFx = () => {
    const next = !fxPreview.on;
    fxPreview.set(next);
    speak(next ? "Effects in preview on." : "Effects in preview off.");
  };
  // C: Add as clip from what the side panel shows. ⇧C: the Clips step, or back to the step you were on
  const clipSpec = specFor(mapData ?? null, map.resolved, hasEdit ? editSel : null);
  const addClipKey = () => clipBank.addFromKey(clipSpec);
  const toggleTab = () => {
    goClips(!onClips);
    setPendingFocus({ clips: !onClips });
  };
  const { dropCutEdge, stepCutEdge } = useCutEdges(held, actions, mapData, speak);
  /** 1–9, and Timeline › Camera for the ones past them: camera `n` on the cut at the playhead */
  const putCamera = (n: number) => {
    const cam = project.cameras[n - 1];
    const at = shotAt(shots, playhead.get());
    if (!cam) speak(`There is no camera ${n}.`);
    else if (!at) speak("No cut at the playhead.");
    else if (cam.id !== at.camera_id && footageIn(blocksByCamera[cam.id], at) === "none") speak(`${cam.label} has no footage in this cut.`);
    else actions.setCamera(at, cam.id);
  };
  useMenuHandler(SCREEN_ACTIONS.putCamera, step === "cuts" && hasEdit && !clipOpen ? (n) => putCamera(Number(n)) : null);
  const [snapOn, setSnapOn] = useState(() => readStored(SNAP_KEY) !== false);
  const hasBeats = (mapData?.grid.beats.length ?? 0) > 1;
  const toggleSnap = () => {
    if (!hasBeats) return speak(`${NO_BEATS}.`);
    writeNow(SNAP_KEY, !snapOn);
    setSnapOn(!snapOn);
    speak(snapOn ? "Snap is off." : "Snap is on.");
  };
  const snap = useMemo(() => (snapOn && hasBeats && mapData ? { data: mapData, at: (t: number, v: View, w: number) => snapAt(mapData, v, w, t) } : null), [snapOn, hasBeats, mapData]);
  const editKeys = {
    putCamera,
    onColour, pickCamera: colourStage.pickCamera, hasEdit, shots, editSel, selectShots, toggleView, toggleFx, addClipKey, toggleTab, panelOn: master !== "unset" && lanes.length > 0,
    history, actions, target, cameras: project.cameras, playFrom: map.playFrom, speak, stepCutEdge: cutsHere && hasEdit ? stepCutEdge : null,
    clipOpen, moveClip: clipStep.move, backToClips: () => navigate(`/p/${project.id}/clips`), togglePhone: () => setPhoneGuide((on) => !on),
    toggleSidePanels: ws.toggleSide, toggleSnap, galleryOn, exportOn: step === "export", addClip: () => mapData && !readOnly && setAddingClip(true), clockFrom,
  };
  const dropsKey = useTimelineKeys(editKeys, { map, edges, maximised, setMaximised, preview, fps, playback: { ...playback, toggle: playPause } });

  // once the asked-for step shows: Show in clips focuses its row; ⇧C moves focus into the panel it shows
  // (the first clip, else the page; a panel's title; on Drops its selected tab)
  useEffect(() => {
    if (!pendingFocus || onClips !== pendingFocus.clips) return;
    setPendingFocus(null);
    if (pendingFocus.clip !== undefined) setClipFocus((f) => ({ id: pendingFocus.clip ?? null, token: f.token + 1 }));
    else if (onClips) setClipFocus((f) => ({ id: null, token: f.token + 1 }));
    else (document.querySelector<HTMLElement>(".tl-side-stack .side-title") ?? document.querySelector<HTMLElement>('.drops-panel [role="tab"][aria-selected="true"]'))?.focus();
  }, [pendingFocus, onClips, setClipFocus, setPendingFocus]);
  // back from a clip: its card has the focus
  const wasOpen = useRef<string | null>(null);
  useEffect(() => {
    const was = wasOpen.current;
    wasOpen.current = clipOpen ? openClipId : null;
    if (was && galleryOn) setClipFocus((f) => ({ id: was, token: f.token + 1 }));
  }, [clipOpen, openClipId, galleryOn, setClipFocus]);
  const openClip = useCallback((c: Clip) => navigate(`/p/${project.id}/clips/${encodeURIComponent(c.id)}`), [navigate, project.id]);
  // the thumbnail's stand-in until its picture loads (or when it has none): the colour of the set's camera at its start
  const clipThumb = useCallback((c: Clip) => cameraColor(project.cameras, shotAt(setShots, c.start)?.camera_id ?? null), [project.cameras, setShots]);
  // ---- the generator controls, the shot menu and the inspector ----
  const coverage = useMemo(() => Object.fromEntries(lanes.map((l) => [l.camera.id, coverageFraction(placedBlocks(l.blocks), masterDuration)])), [lanes, masterDuration]);
  const lockedN = shots.filter((s) => s.locked).length;
  const wholeSetStart = shots.length ? shots[0].start : null;
  const wholeSetEnd = shots.length ? shots[shots.length - 1].end : null;
  const wholeSet: EditRange | null = wholeSetStart !== null && wholeSetEnd !== null ? { start: wholeSetStart, end: wholeSetEnd } : null;
  const noRatios = !editView || Object.keys(editView.settings.ratios).length === 0;
  // one camera with footage: no mix control shows, so the menu doesn't offer to reset one
  const oneCamera = !!editView?.edit?.notes.some((n) => n.code === "one_camera");
  const defaults = useSaveDefaults(project.id, speak);
  /** set below, once the Cuts panel's level and question exist */
  const resetMix = useRef<() => void>(() => {});
  const editMenu = useMemo<MenuItem[]>(
    () => [
      { label: history.undoLabel ? `Undo ${history.undoLabel}` : "Undo", edit: true, disabled: !history.undoLabel, run: history.undo },
      { label: history.redoLabel ? `Redo ${history.redoLabel}` : "Redo", edit: true, disabled: !history.redoLabel, run: history.redo },
      { label: "Re-cut all", edit: true, disabled: !shots.length || lockedN === shots.length, run: actions.rerollAll },
      { label: "Unlock all cuts…", edit: true, disabled: lockedN === 0, run: () => wholeSet && actions.askUnlock(wholeSet) },
      { label: "Reset camera mix", edit: true, disabled: noRatios || oneCamera, run: () => resetMix.current() },
      ...(clipOpen ? [] : [{ label: "Use these settings for new projects", disabled: readOnly, run: defaults.save }]),
      ...(clipOpen ? [] : [{ label: videoView === "program" ? "Show Cameras" : "Show Program", run: toggleView }]),
    ],
    // the whole set's two ends stand for it (the object is new on every render)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [history, shots.length, lockedN, wholeSetStart, wholeSetEnd, noRatios, oneCamera, actions, videoView, toggleView, defaults.save, readOnly, clipOpen],
  );
  const refetchEdit = edit.refetch;
  const retryEdit = useCallback(() => void refetchEdit(), [refetchEdit]);
  // ---- the Cuts and Motion panels' ladder: the level the selection (or a crumb) picks, one for both steps ----
  const cuts = useLadderLevel(hasEdit ? editSel : null, map.selection, map.resolved, mapData ?? null, shots);
  // ---- a clip open: the vertical monitor, its framing and its playback (loops inside it, the master faded as exported) ----
  const clipNow = clipOpen ? clipStep.clip : null;
  const playSpan = clipNow ? (clipStep.span ?? clipNow) : null;
  clipPlay.current = clipNow && playSpan ? { start: playSpan.start, end: playSpan.end, fade_out_s: clipNow.fade_out_s } : null;
  const playKey = clipPlay.current ? `${clipPlay.current.start}|${clipPlay.current.end}|${clipPlay.current.fade_out_s}` : "";
  useEffect(() => setGain(playhead.get()), [playKey, setGain, playhead]);
  const vertical = useVerticalMonitor({
    projectId: project.id,
    on: clipOpen && !!playSpan,
    project,
    clip: playSpan,
    fps: fps.num / fps.den,
    shot: airShot,
    playhead,
    clipShots,
    level: cuts.level,
    framing,
    applyOps: clipEdit.applyOps,
  });
  // ---- aiming the cuts of 360 cameras: on the picture, and in the panel ----
  const clipAspect = clipOpen ? framing.frame[0] / framing.frame[1] : 16 / 9;
  /** in a clip, with no cut picked: every cut of the angle */
  const aimAll = clipOpen && cuts.level.kind !== "cut";
  const pickAimed = useCallback((s: Shot) => !aimAll && selectShots(shotSelection(s, shots)), [aimAll, selectShots, shots]);
  const aiming = useCutAim({ projectId: project.id, project, shots, edit: (clipOpen && openClipId) || "", program: onColour || videoView === "program", aspect: clipAspect, playhead, frame, actions, seekTo, pause, onPick: pickAimed, save: saveSetting });
  const { looks } = aiming;
  const aims = useMemo(() => ({ looks, aspect: clipAspect }), [looks, clipAspect]);
  const airAim = cutsHere && programLive ? aiming.of(airShot, aimAll) : null;
  const clipAim = clipOpen ? aiming.of(vertical.targetShot, true) : null;
  const asker = useAsk(JSON.stringify(cuts.level));
  // a question belongs to the step it was asked on too: another step drops it
  const { cancel: cancelAsk } = asker;
  useEffect(() => cancelAsk(), [step, cancelAsk]);
  // the ⋯ menu's Reset camera mix: on Cuts it asks like the panel's (at the whole set)
  resetMix.current = () => {
    if (step !== "cuts" || !editView?.edit) return actions.setRatios({});
    cuts.setLevel({ kind: "set" });
    askResetMix(asker, editView.settings, mapData ?? NO_MAP, actions);
  };
  // clicking empty timeline (not a cut, a section or any other block) means the whole set (spec §5.2)
  const { reset: resetLevel } = cuts;
  const bgLive = useRef({ editSel, mapSel: map.selection });
  bgLive.current = { editSel, mapSel: map.selection };
  // another clip (or none): its own cuts, nothing selected, the whole clip
  useEffect(() => {
    setEditSel(null);
    resetLevel();
  }, [openClipId, resetLevel]);
  const onBackground = useCallback(() => {
    if (bgLive.current.editSel) selectShots(null);
    if (bgLive.current.mapSel) setSelection(null);
    resetLevel();
  }, [selectShots, setSelection, resetLevel]);
  const inSelect = useCallback((x: number) => !!editSel && editSel.kind === "shot" && x >= editSel.start && x < editSel.end, [editSel]);
  const playheadIn = usePlayheadSelect(playhead, inSelect);
  const fxOffNow = !fxPreview.on;
  // the accent custom dots: sections, songs and cuts with their own setting (Cuts: cut rate and mix; Motion: Motion)
  const marks = useMemo(
    () =>
      editView?.edit && mapData
        ? step === "cuts"
          ? customMarks(editView.settings, editView.edit, mapData)
          : step === "motion"
            ? motionMarks(editView.effects, editView.edit, mapData)
            : undefined
        : undefined,
    [step, editView, mapData],
  );
  const cutMarks = useMemo(() => marks?.filter((m) => m.level === "cut").map((m) => m.t), [marks]);
  const ladder = useMemo(
    () =>
      step === "motion" && editView
        ? (blockedId: string | undefined) => (
            <MotionPanel
              view={editView}
              data={mapData ?? null}
              level={cuts.level}
              onLevel={cuts.setLevel}
              actions={actions}
              asker={asker}
              defaults={defaults}
              blockedId={blockedId}
              project={project}
              readOnly={readOnly}
            />
          )
        : step === "cuts" && editView?.edit
        ? (blockedId: string | undefined) => (
            <CutsPanel
              project={project}
              view={editView}
              data={mapData ?? null}
              level={cuts.level}
              onLevel={cuts.setLevel}
              actions={actions}
              coverage={coverage}
              blocks={blocksByCamera}
              grid={mapData?.grid ?? null}
              asker={asker}
              playheadIn={playheadIn}
              now={now}
              fxOff={fxOffNow}
              clip={clipUi}
              blockedId={blockedId}
              aiming={aiming}
            />
          )
        : undefined,
    [aiming, step, editView, project, readOnly, mapData, cuts.level, cuts.setLevel, actions, coverage, blocksByCamera, asker, playheadIn, now, fxOffNow, clipUi, defaults],
  );
  const showPanel = master !== "unset" && lanes.length > 0;
  // the panel beside the video follows the step: Cuts the generator controls, Motion the Motion ladder, an open clip its own panel (the Clips page has none)
  const editPanel = showPanel && (step === "cuts" || step === "motion") ? (
    <EditPanel
      step={step}
      project={project}
      view={editView}
      error={edit.error}
      actions={actions}
      analysis={analysisBrief}
      coverage={coverage}
      target={editView?.edit ? target : null}
      menu={editMenu}
      onRetryLoad={retryEdit}
      ladder={ladder}
      onJump={seekTo}
    />
  ) : null;
  const cutMenu = useShotMenu(selectShots, shotsNow, actions, map);
  const { openShotMenu } = cutMenu;
  const { songMaybe, partExtras } = useSectionExtras({ project, step, map, editView, shots, hasEdit, actions, clipUi });
  // stable props: the EDIT lane re-renders for its own changes, not for every frame of the playhead
  const unsure = useMemo(() => mapData?.grid.unsure ?? NO_SPANS, [mapData]);
  const beatS = useMemo(() => (mapData?.grid ? beatPeriod(mapData.grid) : null), [mapData]);
  const dropLines = useMemo(() => <DropLines data={mapData} view={view} widthPx={widthPx} dim={ms.dim} />, [mapData, view, widthPx, ms.dim]);
  const editNote = editLaneNote(editView);
  // the Cuts row: why each cut is there, and the selected cut's edges drag (not while the edit can't change)
  const cutWhy = useMemo(() => (cutsHere && mapData ? (sh: Shot) => whyText(sh, mapData) : undefined), [cutsHere, mapData]);
  const cutEdges = useMemo(
    () => (cutsHere && mapData && !actions.blocked ? { grid: mapData.grid, onMove: dropCutEdge, onStep: stepCutEdge, held: heldEdges, busy: actions.busy === "Updating…" } : null),
    [cutsHere, mapData, actions.blocked, dropCutEdge, stepCutEdge, heldEdges, actions.busy],
  );
  // an open clip's own copy or re-cut: its panel says it, so the Cuts row does only while the panel is collapsed
  const clipFailed = clipOpen && !!clipStep.failError;
  const editUnread = !!edit.error && (!editView || edit.errorKind === "load");
  // what failed is said once: the open panel has the words and Try again, so the Cuts row leaves them to it
  const failInPanel =
    !ws.layout.sideCollapsed &&
    (clipOpen
      ? editUnread ? !!clipStep.clip : clipFailed
      : !checks.shown && (editUnread ? !editView && (step === "cuts" || step === "motion") : step === "cuts" && !!actions.genFail));
  const showEditLane = master !== "unset" && lanes.length > 0 && (!!editView || !!edit.error);
  const editSlot = showEditLane
    ? {
        chips,
        onRetryMotion: motionFailed ? actions.retrySave : undefined,
        head: <EditLaneHead view={editView} error={motionFailed ? null : edit.error} errorKind={edit.errorKind} genFailed={clipFailed || !!actions.genFail} inPanel={failInPanel} onRetryGenerate={clipFailed ? clipStep.retry : actions.retryGenerate} saving={edit.saving} busy={actions.busy} blocked={actions.blocked} onRetry={() => void edit.refetch()} menu={editView?.edit ? <PanelMenu items={editMenu} readOnly={!!actions.blocked} reason={actions.blocked ?? ""} label="Cuts row actions" /> : undefined} />,
        lane: (
          <EditLane
            shots={shots}
            project={project}
            blocks={blocksByCamera}
            view={view}
            widthPx={widthPx}
            masterDuration={masterDuration}
            selection={editSel}
            unsure={unsure}
            beatPeriod={beatS}
            note={editNote}
            overlay={dropLines}
            onSelect={selectShots}
            onShotMenu={openShotMenu}
            onSeek={seekTo}
            onDragActive={onDragActive}
            onPan={panView}
            marks={cutMarks}
            why={cutWhy}
            edgeDrag={cutEdges}
          />
        ),
        motion: (
          <MotionLane
            shots={shots}
            view={view}
            widthPx={widthPx}
            fx={editView?.effects ?? null}
            data={mapData ?? null}
            edit={editView?.edit ?? null}
            cams={camZoom}
            caps={sharpCaps}
            selection={editSel}
            onSelect={selectShots}
            onSeek={seekTo}
            loadFailed={!editView && !!edit.error}
          />
        ),
      }
    : null;
  // the camera rows: where the video uses each camera, on Cuts and in an open clip; elsewhere only what is wrong
  const musicS = mapData?.grid_stats?.music_start ?? null;
  const musicE = mapData?.grid_stats?.music_end ?? null;
  const musicSpan = useMemo(() => (musicS !== null && musicE !== null && musicE > musicS ? { start: musicS, end: musicE } : null), [musicS, musicE]);
  const { setCamera } = actions;
  const canUse = !actions.blocked && !actions.busy;
  const cameraUse = useMemo(
    () =>
      (step === "cuts" || clipOpen) && shots.length > 0
        ? { shots, music: musicSpan ?? { start: 0, end: masterDuration }, onUse: canUse ? (s: Shot, id: string) => void setCamera(s, id) : null }
        : null,
    [step, clipOpen, shots, musicSpan, masterDuration, canUse, setCamera],
  );
  const { shows, showSuggested, showWarnings, room, roomSounds, hearRoom, setHearRoom } = useTimelineShows({ project, map, exportView: exportHook.view, hasEdit, editSel, videoView, effects: fxPreview.on, history });

  const { onDrops, showSongMapSide, clearSelection, closeCut, openSummary, backToDrops, watchK, watchDrop } = useDropsSide({ step, map, onClips, walkable, selectShots, playhead });
  // the side panel below shows its own accent (Re-run analysis, Make it a drop): the strip then has none
  // the shot inspector beside the timeline (not on Cuts or Motion: a cut is a level of the panel there)
  const shotSide = !!editSel && hasEdit && step !== "cuts" && step !== "motion" && !onColour;
  // off Drops the panel's Make it a drop is a plain button: only its Re-run analysis can be accent there
  // the step panel's own accent (Generate / Update edit on Cuts, the save on Export) wins: the song map
  // panel's Re-run analysis then shows as a plain button, so a screen never has two
  const stepPanelShown = master !== "unset" && lanes.length > 0;
  const stepOwnsAmber = stepPanelShown && ((step === "cuts" && !!editView && (!editView.edit || editView.status === "stale")) || step === "export");
  const sideAmber =
    master !== "unset" && !shotSide && showSongMapSide && !stepOwnsAmber && sidePrimary(ms, map.analysisJob, onDrops ? map.resolved : null);
  // the panel's own accent: Generate edit with no edit, Update edit on a stale one
  const panelAmber = !!editView && (!editView.edit || editView.status === "stale");
  const cutsNote =
    step === "cuts" && master !== "unset" && lanes.length > 0 && editView ? (
      <>
        <StepNote
          status={!editView.edit ? (actions.generating ? "Making your cut…" : "No cuts yet") : "Your cut is ready"}
          links={
            (editView.waiting_sync ?? 0) > 0 && <WaitingSync projectId={project.id} n={editView.waiting_sync ?? 0} />
          }
        />
        {hasEdit && !panelAmber && !sideAmber && watchDrop && (
          <Button className="watch-drop" onClick={() => map.playFrom(watchDrop.t)}>
            <Icon name="play" />
            {`Watch drop ${watchK + 1}`}
          </Button>
        )}
      </>
    ) : null;
  const motionNote =
    step === "motion" && master !== "unset" && lanes.length > 0 && editView ? (
      <StepNote
        status={!editView.edit ? "No cuts yet" : motionStatus(motionPreset)}
        links={
          panelAmber && (
            <Link className="next-step-link" to={`/p/${project.id}/cuts`}>
              {editView?.edit ? "Update on Cuts" : "Go to Cuts"}
            </Link>
          )
        }
      />
    ) : null;
  // said once: a clip is its own edit
  const clipNote = clipOpen ? <StepNote status="Changes here never touch your full set." /> : null;
  const clipView = clipEdit.view;
  const clipPanel = !clipOpen || master === "unset" || !lanes.length ? null : (
    <ClipPanel
      projectId={project.id}
      hook={clipsHook}
      cameras={project.cameras}
      rooms={project.room_sounds}
      setPlays={playing}
      onHear={hearAlone}
      soundVersion={exportVersion}
      roomCameraId={exportHook.view?.room_camera_id ?? null}
      quiet={!!sideAmber}
      clip={clipStep.clip}
      status={clipsHook.status}
      onRetryClips={() => void clipsHook.refetch()}
      now={now}
      view={clipView}
      loadFailed={!!clipEdit.error && clipEdit.errorKind === "load"}
      onRetryEdit={() => void clipEdit.refetch()}
      span={clipStep.span}
      bars={clipStep.bars}
      lengths={clipStep.lengths}
      dropT={clipStep.dropT}
      onLength={(edge, d) => void clipStep.move(edge, d)}
      stopNote={clipStep.stop}
      blocked={clipActions.blocked}
      making={clipStep.making}
      onRecut={clipStep.recut}
      recutting={clipStep.recutting}
      failed={clipStep.failed}
      failDetail={clipStep.failError?.detail || null}
      onRetry={clipStep.retry}
      level={cuts.level}
      data={mapData ?? null}
      framing={
        clipAim ? (
          <AimSection aiming={aiming} a={clipAim} project={project} aspect={clipAspect} disabled={!!clipActions.blocked} refused={aimAll && clipActions.opFail?.op === "set_aim" ? clipActions.opFail.reason : null} />
        ) : vertical.target && !vertical.whole && (
          <FramingSection
            target={vertical.target}
            chip={chips?.[vertical.target.cameraId] ?? null}
            note={vertical.dragNote ?? FRAMING_HINT}
            blocked={clipActions.blocked}
            onMode={(m) => void vertical.setMode(m)}
            onStep={(d) => void vertical.step(d)}
            onBack={() => void vertical.back()}
            onFindPeople={() => void vertical.findPeople()}
            picking={vertical.picking}
            onPicking={(on) => {
              if (on) pause(); // the person clicked is the one in the picture shown
              vertical.setPicking(on);
            }}
            onUnpick={() => void vertical.unpickDj()}
            problem={vertical.problem}
          />
        )
      }
      cuts={
        clipView?.edit && (
          <CutsPanel
            project={project}
            view={clipView}
            data={mapData ?? null}
            level={cuts.level}
            onLevel={cuts.setLevel}
            actions={clipActions}
            coverage={coverage}
            blocks={blocksByCamera}
            grid={mapData?.grid ?? null}
            asker={asker}
            playheadIn={playheadIn}
            now={now}
            fxOff={fxOffNow}
            scope="clip"
          />
        )
      }
      // the clip's own Motion: the slot for the Motion panel's clip form (components/motion), on this clip's edit
      motion={
        clipView && (
          <MotionPanel view={clipView} data={mapData ?? null} level={cuts.level} onLevel={cuts.setLevel} actions={clipActions} asker={asker} defaults={defaults} scope="clip" project={project} readOnly={readOnly} />
        )
      }
    />
  );
  // ---- the Export step: a screen of its own, with no timeline (components/ExportScreen) ----
  const onExport = step === "export";
  const exportView = exportHook.view;
  const exportOn = onExport && master !== "unset" && lanes.length > 0;
  // a name typed in the YouTube chapters is the song map's rename (its Undo step); off for the song map's own reasons
  const renameOff = readOnly ? ENGINE_DOWN : !map.ms.data || map.ms.readOnly ? PAUSED : map.ms.noBeats ? COPY.noBeats : null;
  const renameSong = (index: number, name: string) => {
    const data = map.ms.data;
    if (data?.songs[index]) map.edit(edits.renameSong(data, index, name));
  };
  // where the music starts and ends: the song map's edit (its Undo step); the export view follows on refetch
  const musicBounds = map.ms.data?.overrides.music_bounds ?? [];
  const exportMusic: MusicEdges | undefined = map.ms.data
    ? {
        duration: map.ms.data.duration_s,
        edited: { start: musicBounds.some((b) => b.edge === "start"), end: musicBounds.some((b) => b.edge === "end") },
        now,
        set: (edge, t) => map.edit(edits.setMusicEdge(edge, t)),
        off: renameOff,
      }
    : undefined;
  // no camera in time with the music, or none at all: the panel still saves the sound, once the music is analyzed
  const soundOnly = master !== "unset" && editView?.blocked_reason === "no_synced_camera";
  const exportPage = exportOn || (onExport && soundOnly && exportView?.blocked_reason === "no_synced_camera");
  useEffect(() => {
    if (exportPage) pause();
  }, [exportPage, pause]);
  const lights = colour.view?.grade?.lights;
  const lightRow =
    onColour && lights && lights.length > 1
      ? { head: <LightLaneHead />, lane: <LightLane lights={lights} view={view} widthPx={widthPx} end={setShots.at(-1)?.end ?? musicSpan?.end ?? masterDuration} disabled={readOnly || colour.auto !== null || colour.busy} onMove={moveLight} onEdgeDrag={onEdgeDrag} /> }
      : null;
  const colourPanel = onColour && master !== "unset" && lanes.length > 0 ? (
    <ColourPanel project={project} colour={colour} exp={exportHook} stage={colourStage} cameras={stageCameras} playhead={playhead} seekTo={seekTo} shots={setShots} data={mapData ?? null} blocked={readOnly ? ENGINE_DOWN : null} />
  ) : null;
  const clipHandles =
    clipOpen && clipStep.span && clipStep.beats.length ? (
      <ClipHandles
        view={view}
        widthPx={widthPx}
        span={clipStep.span}
        beats={clipStep.beats}
        downbeats={clipStep.downbeats}
        drops={clipStep.drops}
        onChange={clipStep.setSpan}
        onReveal={revealHandle}
      />
    ) : undefined;
  // the picture as the export fades it: in the Program view, and in either view while the preview plays (read per frame by the picture)
  const fading = onExport && !!exportPlan && (videoView === "program" || !!preview.playing);
  const opacityAt = useMemo(
    () =>
      fading && exportPlan
        ? (x: number) => {
            const f = pictureOpacity(x, exportPlan);
            return f < 1 - 1e-6 ? f : null;
          }
        : null,
    [fading, exportPlan],
  );
  // ---- the To check list: where it shows, and what settles each line ----
  /** the list has a place beside the timeline: not on the Clips page, in a clip or on Export */
  const checksHere = !onClips && !onExport;
  const checksShown = checks.shown && checksHere && stepPanelShown;
  const openChecks = useCallback(() => {
    selectShots(null);
    setSelection(null);
    showChecks(true);
    ws.setSideCollapsed(false);
    if (!checksHere) navigate(`/p/${project.id}/cuts`);
  }, [selectShots, setSelection, showChecks, ws, checksHere, navigate, project.id]);
  const pickFlag = useCallback(
    (c: Check) => {
      openChecks();
      pickCheck(c);
    },
    [openChecks, pickCheck],
  );
  /** what settles a line, in the words of its button */
  const checkActs = (c: Check): CheckAct[] => {
    const a = ms.data;
    const mapOff = ms.readOnly ? PAUSED : null;
    const save = (e: Edit | null) => e && map.edit({ ...e, select: undefined });
    const leave = (run: () => void) => () => {
      showChecks(false);
      run();
    };
    if (c.kind === "drop") {
      if (!a) return [];
      const yes = c.drop.off_downbeat ? edits.snapConfirm(a, c.drop) : edits.confirmDrop(a, c.drop);
      return [...(yes ? [{ label: "It is a drop", off: mapOff, run: () => save(yes) }] : []), { label: "Remove it", off: mapOff, run: () => save(edits.removeDrop(a, c.drop)) }];
    }
    if (c.kind === "song") {
      if (!a) return [];
      return [
        ...(c.into !== null ? [{ label: `Join it to song ${c.into + 1}`, off: mapOff, run: () => save(edits.deleteSong(a, c.index)) }] : []),
        { label: "Name it", off: mapOff, leaves: true, run: () => map.rename({ kind: "song", t: c.t }) },
      ];
    }
    if (c.kind === "colour") {
      const profile = colour.view?.cameras.find((x) => x.camera_id === c.cameraId)?.profile as LogProfileId | undefined;
      if (c.ownFile && profile)
        return [
          {
            label: "Use BoothSync's conversion",
            off: colour.busy ? "Saving…" : null,
            run: () => void dropOwnFile(settingSteps, colour.run, profile).then((ok) => !ok && speak("Couldn't change the color file. Try again.")),
          },
        ];
      return [
        {
          label: onColour ? "Show its color" : "Open Color",
          leaves: true,
          run: leave(() => {
            colourStage.pickCamera(c.cameraId);
            if (!onColour) navigate(`/p/${project.id}/colour`);
          }),
        },
      ];
    }
    if (c.kind === "cut")
      return [
        {
          label: "Open this cut",
          leaves: true,
          run: leave(() => {
            if (!onCutsStep) navigate(`/p/${project.id}/cuts`);
            selectShots(shotSelection(c.shot, setShots));
          }),
        },
      ];
    if (c.kind === "sync") return [{ label: "Line it up", leaves: true, run: () => navigate(`/p/${project.id}/sync?rec=${encodeURIComponent(c.recId)}`) }];
    return [{ label: "Zoom out", off: setActions.blocked, run: () => setActions.setMotionStyle({ keep_sharp: true }, "Keep the picture sharp on.", "Keep sharp on") }];
  };
  const checkRow = useMemo(
    () => (checks.open.length ? { head: <CheckLaneHead n={checks.open.length} />, lane: <CheckLane items={checks.open} picked={checksShown ? checks.picked : null} view={view} widthPx={widthPx} onPick={pickFlag} /> } : null),
    [checks.open, checks.picked, checksShown, view, widthPx, pickFlag],
  );
  /** the View menu: what the rows and the picture show, how tall the lanes are, how the screen is laid out */
  const viewMenu = (
    <>
      <ShowSwitches t={shows} />
      {onColour && lanes.length > 0 && <ClippingSwitch stage={colourStage} />}
      {room && <Switch label="Hear the room" title={`${room.label}, under the music`} checked={hearRoom} disabled={!roomSounds.length} onChange={() => setHearRoom(!hearRoom)} />}
      {clipOpen && <Switch label="Phone buttons" title="Phone buttons (F)" checked={phoneGuide} onChange={() => setPhoneGuide(!phoneGuide)} />}
      {checksHere && checks.open.length === 0 && checks.checked.length > 0 && (
        <div className="view-row">
          <Button size="sm" onClick={openChecks}>
            <Icon name="marker" />
            {`Show ${checks.checked.length} checked`}
          </Button>
        </div>
      )}
      <ResetRows onReset={laneSizes.resetRows} />
      {lanes.length > 0 && <LayoutChoices ws={ws} />}
    </>
  );
  // ---- the way forward: one button at the app bar's right, on every step but the last. White unless the
  // screen holds something more pressing (Make cuts, Update cuts, Re-run analysis, Re-cut all, Save clip) ----
  const noFootage = master === "unset" ? "Add the music first" : lanes.length === 0 ? "Add a camera first" : null;
  const noCuts = editView && !editView.edit ? "Make your cuts first" : null;
  const go = (to: string) => () => navigate(`/p/${project.id}/${to}`);
  // Auto grade is the white button on Color until it has been used
  const autoWaits = !!colour.view?.auto?.available && !colour.view.auto.done;
  const nextButton = onDrops ? (
    // grey while any drop is left (the panel's answer is the white button then); off only with no music, when there is nothing here
    <NextStepButton name="Cuts" primary={!!progress?.done} disabled={master === "unset"} reason={noFootage} onClick={go("cuts")} />
  ) : step === "cuts" ? (
    <NextStepButton name="Motion" primary={!panelAmber && !sideAmber} disabled={!editView?.edit || !!noFootage} reason={noFootage ?? noCuts} onClick={go("motion")} />
  ) : step === "motion" ? (
    <NextStepButton name="Color" primary={!panelAmber && !sideAmber} disabled={!editView?.edit || !!noFootage} reason={noFootage ?? noCuts} onClick={go("colour")} />
  ) : onColour ? (
    <NextStepButton name="Clips" primary={!sideAmber && !autoWaits && !soundOnly} disabled={!soundOnly && (!editView?.edit || !!noFootage)} reason={noFootage ?? noCuts} onClick={go("clips")} />
  ) : onClips ? (
    <NextStepButton name="Export" primary={galleryOn && exportableClips(clipsHook.clips).length > 0} disabled={!soundOnly && (!editView?.edit || !!noFootage)} reason={noFootage ?? noCuts} onClick={go("export")} />
  ) : null;
  // the panel beside the video: on Drops the video stands alone (one accent per state)
  const topPanel = onDrops ? null : onClips ? clipPanel : onExport ? null : onColour ? colourPanel : editPanel;
  const panelNote = onClips ? clipNote : onExport ? null : step === "motion" ? motionNote : cutsNote;

  // over the picture: the drop countdown while playing on Drops, or a clip's vertical window; each reads the playhead itself
  const vMonitorAt = vertical.monitorAt;
  const vTarget = vertical.target;
  const { pickDj, setPicking } = vertical;
  // Cuts: a Look tried from its tile plays over the program (its picture must be on screen)
  const lookStage = step === "cuts" && !clipOpen && programLive && !ws.layout.videoCollapsed && masterDuration > 0;
  const foundDrops = useMemo(() => (mapData ? foundList(mapData) : []), [mapData]);
  const pictureOverlay = useMemo(
    () =>
      onColour ? (
        <StageOver playhead={playhead} airAt={stageAir} cameras={stageCameras} showing={colourStage.showing} picking={colourStage.picking} onPickEnd={() => colourStage.setPicking(null)} shaping={colourStage.shaping} />
      ) : onDrops && mapData && playing && !masterBuffering ? ( // the transport's "Loading the music…" stands in this spot
        <DropCountdown playhead={playhead} data={mapData} />
      ) : clipOpen && airAim ? (
        <AimOver aiming={aiming} a={airAim} aspect={clipAspect} clip phone={phoneGuide} playing={playing} blocked={clipActions.blocked} />
      ) : clipOpen ? (
        <ClipWindow
          playhead={playhead}
          monitorAt={vMonitorAt}
          zoomShot={fxPreview.on ? airShot : null}
          phone={phoneGuide}
          startX={vTarget?.framing.x ?? 0.5}
          xAfterDrag={vertical.xAfterDrag}
          onPreview={vertical.preview}
          onCommit={vertical.setX}
          blocked={clipActions.blocked ?? (vertical.whole ? NOTHING_TO_FRAME : null)}
          picking={vertical.picking}
          onPick={(at) => void pickDj(playhead.get(), at)}
          onPickEnd={() => setPicking(false)}
        />
      ) : lookStage ? (
        <>
          {airAim && <AimOver aiming={aiming} a={airAim} aspect={16 / 9} playing={playing} blocked={actions.blocked} />}
          <LookPreview project={project} shots={shots} drops={foundDrops} playhead={playhead} end={masterDuration} playing={playing} onPause={pause} music={master === "ok"} motion={fxPreview.on} />
        </>
      ) : null,
    [onColour, stageAir, stageCameras, colourStage, onDrops, mapData, playing, masterBuffering, playhead, clipOpen, vMonitorAt, fxPreview.on, airShot, airAim, aiming, clipAspect, actions.blocked, phoneGuide, vTarget, vertical.xAfterDrag, vertical.preview, vertical.setX, vertical.picking, pickDj, setPicking, clipActions.blocked, vertical.whole, lookStage, project, shots, foundDrops, masterDuration, pause, master],
  );
  const peaks = useMasterPeaks(project.id, master === "ok", view, masterDuration, widthPx, project.master_audio ? `${project.master_audio.path} ${project.master_audio.duration_s}` : "");
  const roomRow = useRoomRow(project, room, view, widthPx, !isFolded(laneSizes.sizes, "room"));
  const maxS = range.end - range.start;
  const span = view.end - view.start;
  const canZoom = master !== "unset" && widthPx > 0 && maxS > minS;
  // Fit height: every row on screen shares what the timeline has under its ruler
  const fitRowHeights = () => {
    const el = workRef.current?.querySelector<HTMLElement>(".timeline");
    if (!el) return;
    const ids = lanes.map((l) => l.camera.id);
    laneSizes.fit(rowsShown(laneSizes.sizes, ids, !!editSlot, !!editSlot?.motion, !clipOpen, !!room), el.clientHeight - RULER_PX - (checkRow && !clipOpen ? CHECK_PX : 0) - (cameraGroup(ids) ? FOLDED_PX : 0));
  };

  // ---- the workspace: which panels show where, folded or not, on which side ----
  const L = ws.layout;
  const topName = onClips ? "Clip" : onExport ? "Export" : onColour ? "Color" : step === "motion" ? "Motion" : "Cuts";
  // no cameras: the steps that need one say so where their panel would be (Drops works from the music alone)
  const wantsCamera = lanes.length === 0 && master !== "unset" && !onDrops;
  const stepPanel = wantsCamera ? (
    <Panel title={onClips ? "Clips" : topName} icon={onClips ? "clips" : onExport ? "export" : onColour ? "colour" : step === "motion" ? "motion" : "cuts"}>
      <EmptyState
        icon="footage"
        title="Add a camera first"
        action={
          <Link className="btn primary" to={`/p/${project.id}/import`}>
            Go to Import
          </Link>
        }
      />
    </Panel>
  ) : (
    topPanel
  );
  const topShown = wantsCamera || (lanes.length > 0 && master !== "unset" && !!topPanel);
  const rows = stepRows(step, clipOpen);
  const timelineEl = (
        <Timeline
          projectId={project.id}
          lanes={lanes}
          view={view}
          extent={range}
          widthPx={widthPx}
          onWidth={setWidthPx}
          playhead={playhead}
          playing={playing}
          fps={fps}
          masterDuration={masterDuration}
          master={master}
          masterNote={musicOfflineText(project)}
          peaks={peaks}
          room={roomRow}
          selectedCam={selectedCam}
          onScrub={onScrub}
          snap={snap}
          dragGuide={dragGuide}
          sizing={laneSizes}
          onFollow={following ? null : followNow}
          onSeek={seekTo}
          onZoomAt={zoomAround}
          onPan={pan}
          onScrubPan={panView}
          edit={editSlot}
          rows={rows}
          light={lightRow}
          checks={clipOpen ? null : checkRow}
          cameraUse={cameraUse}
          musicSpan={musicSpan}
          onBackground={step === "cuts" || step === "motion" || clipOpen ? onBackground : undefined}
          clockFrom={clockFrom}
          songRows={!clipOpen}
          overlay={clipHandles}
          songMap={{
            head: (
              <SongMapHead
                state={ms}
                onRerun={map.rerunFromDialog}
                rerunBlocked={ms.rerunBlocked}
                saveState={mapUi.saveNote}
                menuItems={mapUi.headMenu.items}
                onMenuOpen={mapUi.headMenu.onOpen}
              />
            ),
            strip: (
              <SongMapStrip
                state={ms}
                view={view}
                widthPx={widthPx}
                selection={map.resolved}
                rawSelection={map.selection}
                onSelect={map.select}
                onRerun={map.rerunNow}
                onReload={map.reload}
                rerunBlocked={ms.rerunBlocked}
                masterDuration={masterDuration}
                editor={mapUi.stripEditor}
                songBar={rows.sections}
                hidePossible={!showSuggested}
                hideWarnings={!showWarnings}
                marks={marks}
                onSongMaybe={map.playFrom}
              />
            ),
            masterOverlay: dropLines,
            grid: mapData?.grid ?? null,
            gridDim: ms.dim,
          }}
        />
  );
  const bottom: { name: string; el: ReactNode } | null =
    master === "unset"
      ? null
      : checksShown
        ? { name: "To check", el: <ChecksPanel checks={checks} acts={checkActs} off={readOnly ? ENGINE_DOWN : null} onClose={() => showChecks(false)} /> }
      : shotSide && editSel && editView
        ? { name: "Cut", el: (<ShotInspector shots={shots} selection={editSel} project={project} blocks={blocksByCamera} beatPeriod={beatS} actions={actions} onPlayFrom={map.playFrom} fxOff={!fxPreview.on} clip={clipUi} aiming={clipOpen ? aiming : undefined} aspect={clipAspect} onClose={closeCut} />) }
        : !shotSide && onDrops && !showSongMapSide
          ? { name: "Drops", el: (<DropsPanelHere
          playhead={playhead}
          grid={mapData?.grid ?? null}
          projectId={project.id}
          state={ms}
          resolved={map.resolved}
          select={map.select}
          edit={map.edit}
          playFrom={map.playFrom}
          seekTo={seekTo}
          now={now}
          playing={playing}
          onToggle={toggle}
          onRerun={map.rerunNow}
          onReload={map.reload}
          rerunBlocked={ms.rerunBlocked}
          clearSelection={clearSelection}
          onSummary={openSummary}
          keyRef={dropsKey}
          announce={map.announce}
          onUndo={history.undo}
          onUndoMap={map.edits.undo}
          undoStamp={map.edits.undoAt}
        />) }
          : !shotSide && showSongMapSide
            ? { name: "Song map", el: (<SongMapSide
          quiet={stepOwnsAmber}
          onBack={onDrops ? backToDrops : undefined}
          onClose={onDrops ? undefined : clearSelection}
          state={ms}
          selection={map.resolved}
          onSelect={map.select}
          onCheckNext={map.checkNext}
          onRerun={map.rerunNow}
          onReload={map.reload}
          rerunBlocked={ms.rerunBlocked}
          rerunError={map.rerunError}
          job={map.analysisJob}
          renderActions={mapUi.renderActions}
          editsAction={mapUi.editsAction}
          headerMenu={mapUi.headerMenu}
          partExtras={partExtras}
          songMaybe={songMaybe}
        />) }
            : null;
  const hasPicture = lanes.length > 0;
  const { screenRef, workRef, videoBox, screenStyle, rowsFor, bodySide, sideStack, stackName, cells } = useWorkspaceCells({ ws, hasPicture, topShown: topShown && !checksShown, topName, topNote: wantsCamera ? null : panelNote, stepPanel, bottom });

  // the main column: the picture, the transport and the timeline; keyed, so a panel coming, going or moving never remounts it
  const picture = (
    <ProgramPicture
      playhead={playhead}
      lanes={lanes}
      projectId={project.id}
      sync={project.sync}
      outputAspect={outputAspect}
      selectedCam={selectedCam}
      maximised={maximised}
      onSelect={setSelectedCam}
      onToggleMax={toggleMax}
      events={events}
      mode={onColour ? "program" : videoView}
      programAt={onColour ? colourProgramAt : programLive ? programAt : null}
      chips={chips}
      fx={fx}
      fxOn={programLive && fxPreview.on && !onColour /* colour is judged on a still frame, not a moving one */}
      frame={vertical.frame}
      effectsOff={effectsOff && !onColour}
      opacityAt={opacityAt}
      overlay={pictureOverlay}
    />
  );
  const videoEl = (
    <div ref={videoBox} className={L.videoCollapsed ? "ws-video ws-hidden" : "ws-video"} key="video">
      {picture}
    </div>
  );
  const colourSides = onColour && !L.videoCollapsed;
  const mainCol = (
    <div className="tl-main" key="main">
      {master !== "unset" && gate && (
        <div className="ws-strip notice stack-gap" role="status">
          <Icon name="warning" className="warn-icon" />
          <span className="grow">
            {`${gate}.`} Spot-check here or <Link to={`/p/${project.id}/sync`}>Go to Sync</Link>
          </span>
        </div>
      )}
      {hasPicture && (
      <div className={L.videoCollapsed ? "ws-pic ws-top-folded" : colourSides ? "ws-pic colour-stage" : "ws-pic"}>
        {[...(colourSides ? [<StageScopes key="scopes" />] : []), videoEl, ...(colourSides ? [<StageCameras key="cameras" cameras={stageCameras} playhead={playhead} airAt={stageAir} onPick={colourStage.pickCamera} />] : []), ...(L.videoCollapsed ? [<VideoRail key="video-rail" onOpen={() => ws.setVideoCollapsed(false)} />] : [])]}
      </div>
      )}
      {hasPicture && !L.videoCollapsed && (
        <VideoDivider ws={ws} videoBox={videoBox} workRef={workRef} rowsFor={rowsFor} />
      )}
      <div className="ws-trans">
      <TransportLive
        playhead={playhead}
        playing={playing}
        duration={openStart !== null && openEnd !== null ? openEnd - openStart : masterDuration}
        from={clockFrom}
        whole={clipOpen ? "Fit the whole clip" : undefined}
        fps={fps}
        blocked={playBlocked}
        onRetryLoad={loadError && master === "ok" ? retryLoad : null}
        note={playError ? "Couldn't play the music. Press Play to try again." : masterBuffering ? "Loading the music…" : null}
        onToggle={toggle}
        zoomPos={spanToSlider(span, minS, maxS)}
        visibleS={span}
        onZoomPos={(pos) => zoomAtPlayhead(span / sliderToSpan(pos, minS, maxS))}
        onFit={fit}
        canZoom={canZoom}
        rowZoom={{ pos: scaleToSlider(laneSizes.sizes.scale), onPos: (pos) => laneSizes.setScale(sliderToScale(pos)), onFit: fitRowHeights }}
        stage={onColour && hasPicture ? <StageBar stage={colourStage} /> : undefined}
        viewMode={hasEdit && !clipOpen ? { value: videoView, onChange: setVideoView } : null}
        snap={{ on: snapOn, why: hasBeats ? null : NO_BEATS, onToggle: toggleSnap }}
        history={history}
        menu={viewMenu}
      />
      </div>
      <div className="ws-tl">{timelineEl}</div>
      <div className="ws-extras">
      {mapUi.dialog}
      <UnlockDialog actions={actions} />
      <ShotMenus menu={cutMenu} actions={actions} project={project} blocksByCamera={blocksByCamera} />
      </div>
    </div>
  );
  const sideCells = bodySide
    ? // always the stack, keyed by panel: the step's panel never remounts when the song map's comes or goes under it
      cells(mainCol, stackName, <div className="tl-side-stack" data-count={sideStack.length}>{sideStack.map((x) => <Fragment key={x.name}>{x.el}</Fragment>)}</div>, "side")
    : null;
  const workNodes = sideCells ?? [mainCol];
  const panelState = !bodySide ? "none" : L.sideCollapsed ? "rail" : "open";
  const workStyle: React.CSSProperties = { gridTemplateRows: rowsFor(L.videoH) };

  return (
    <LiveColourContext.Provider value={liveColour}>
    <ColourClockContext.Provider value={playhead}>
    <AimContext.Provider value={aims}>
    <SettingStepsContext.Provider value={settingSteps}>
    <EdgeDragContext.Provider value={onEdgeDrag}>
    <div ref={screenRef} className="tl-screen" data-page={galleryOn ? "clips" : clipOpen ? "clip" : exportPage ? "export" : undefined} data-span={clipOpen ? "" : undefined} style={screenStyle} data-side={L.side} data-panels={L.sideCollapsed ? "folded" : "open"} data-video={L.videoCollapsed ? "folded" : "open"}>
      <h1 className="sr-only">{galleryOn ? "Clips" : clipOpen ? "Clip" : exportPage ? "Export" : "Timeline"}</h1>
      <ChecksButton n={checks.open.length} open={checksShown} onClick={() => (checksShown ? showChecks(false) : openChecks())} />
      {nextButton}
      <span className="sr-only" aria-live="polite" data-testid="tl-live">
        {spoken}
      </span>
      <span className="sr-only" aria-live="polite" data-testid="song-map-live">
        {map.spoken}
      </span>
      {master === "ok" && <audio ref={audioRef} src={api.masterUrl(project.id)} preload="auto" />}
      {hearRoom && master === "ok" && <RoomAudition projectId={project.id} sounds={roomSounds} clock={clock} playing={playing} />}
      {onDrops && <DropsTour ready={walkable} />}
      {step !== "drops" && (
        <StepTour key={step} step={step} ready={onClips ? clipOpen && !!clipHandles && !!vertical.target && !!clipView?.edit : onExport ? exportOn && exportView?.status === "ready" : hasEdit} />
      )}

      <NothingYet projectId={project.id} master={master} cameras={lanes.length} clipGone={clipGone} wantsCamera={wantsCamera} />

      {galleryOn && (
        <ClipsGallery
          project={project}
          hook={clipsHook}
          data={mapData ?? null}
          phase={ms.phase}
          pct={ms.pct}
          setShots={setShots}
          blocked={clipUi.blocked}
          say={speak}
          onOpen={openClip}
          onShowInSet={showInSet}
          thumbColor={clipThumb}
          focusReq={clipFocus}
          adding={addingClip}
          onAdding={setAddingClip}
          onExport={(ids) => {
            pickClips(project.id, ids);
            navigate(`/p/${project.id}/export`);
          }}
        />
      )}
      {exportPage && (
        <ExportScreen
          project={project}
          exp={exportHook}
          now={now}
          onJump={seekTo}
          onPlay={playFades}
          playing={preview.playing}
          setPlays={playing}
          onHear={hearAlone}
          soundVersion={exportVersion}
          onRenameSong={renameSong}
          renameOff={renameOff}
          music={exportMusic}
          clips={{ hook: clipsHook, blocked: clipUi.blocked, thumbColor: clipThumb }}
          live={{ picture, playhead, playing: playing || !!watching, onToggle: playPause, seekTo }}
          plan={exportPlan}
          onMoveEnd={moveHandle}
        />
      )}
      {clipOpen && !clipGone && lanes.length > 0 && master !== "unset" && <ClipHead projectId={project.id} clip={clipNow} hook={clipsHook} blocked={clipUi.blocked} say={speak} onOpen={openClip} />}
      {!galleryOn && !exportPage && !clipGone && (lanes.length > 0 || master !== "unset") && (
        <div ref={workRef} className={bodySide ? "tl-work" : "tl-work solo"} style={workStyle} data-side={L.side} data-panel={panelState} data-auto={hasPicture && !L.videoCollapsed && L.videoH === null ? "" : undefined}>
          {workNodes}
        </div>
      )}
    </div>
    </EdgeDragContext.Provider>
    </SettingStepsContext.Provider>
    </AimContext.Provider>
    </ColourClockContext.Provider>
    </LiveColourContext.Provider>
  );
}

