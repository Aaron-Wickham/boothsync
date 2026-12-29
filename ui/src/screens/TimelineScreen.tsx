import { SCREEN_ACTIONS, useMenuHandler, useMenuState } from "../lib/appMenu";
import { Fragment, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePlayhead, usePlayheadSelect, PlayheadStore } from "../lib/playhead";
import { useJobStats } from "../lib/jobs";
import { useLayer } from "../ui/layers";
import { CutCameraTiles } from "../components/cuts/CutLevel";
import { EmptyState } from "../ui/EmptyState";
import { Link, useNavigate } from "react-router-dom";
import { api, colourApi } from "../api/client";
import { EditPanel, PartControls, projectMix, UnlockDialog } from "../components/EditControls";
import EditLane, { drawnEdge, EditLaneHead, editLaneNote, stepEdge, type HeldEdge } from "../components/EditLane";
import LightLane, { LightLaneHead } from "../components/LightLane";
import MotionLane from "../components/MotionLane";
import ShotInspector from "../components/ShotInspector";
import { CutsPanel } from "../components/CutsPanel";
import { MotionPanel } from "../components/MotionPanel";
import { ExportPanel, type MusicEdges } from "../components/ExportPanel";
import { blockedText, EXPORTED_AS, latestExport } from "../lib/exportPanel";
import ExportHandles from "../components/ExportHandles";
import { fadePlan, pictureOpacity, previewView, type Edge, type FadePreview } from "../lib/exportFades";
import { exportShots } from "../lib/exportPicture";
import { useFadePreview } from "../lib/useFadePreview";
import { useEngineEvents } from "../lib/engine";
import { useToast } from "../ui/Toast";
import { useLadderLevel } from "../lib/useLadderLevel";
import { customMarks, motionMarks, whyText } from "../lib/ladder";
import { useMotionPreset } from "../lib/useMotionCatalogue";
import { useAsk } from "../components/cuts/Ask";
import { askResetMix } from "../components/cuts/levels";

const NO_MAP = { songs: [], parts: [], drops: [] };
/** The Motion step's first line: which Motion the set has. */
const motionStatus = (p: { id: string; name: string; builtin?: boolean } | null) =>
  !p ? "Zooms, bigger on drops" : p.id === "still" ? "No motion on your cuts" : p.id === "custom" ? "Your own motion" : `${p.name}${p.builtin === false ? "" : " motion"}`;

import { ClipAction } from "../components/ClipAction";
import { ClipHead } from "../components/clips/ClipHead";
import { ClipsGallery } from "../components/clips/ClipsGallery";
import { ClipPanel } from "../components/clips/ClipPanel";
import ClipHandles from "../components/clips/ClipHandles";
import { useClipStep } from "../lib/useClipStep";
import { LookPreview } from "../components/cuts/LookPreview";
import { useFraming } from "../lib/useFraming";
import { changeAuto } from "../lib/autoGrade";
import { LeftAtContext } from "../lib/leftAt";
import { couldnt, SettingStepsContext, useSettingHistory } from "../lib/settingSteps";
import { FramingSection } from "../components/clips/FramingSection";
import { VerticalWindow } from "../components/clips/VerticalWindow";
import { useVerticalMonitor } from "../lib/useVerticalMonitor";
import { clipMasterGain, loopTime, type ClipTimes } from "../lib/clipPlayback";
import { cameraZoomMap } from "../lib/cameraZoom";
import { effectFrame } from "../lib/effects";
import { StepTour } from "../components/StepTour";
import { useSaveDefaults } from "../lib/useSaveDefaults";
import { ContextMenu, PanelMenu, type MenuItem } from "../components/SongMapActions";
import type { CamChipInfo } from "../components/Lane";
import { AFTER_SLATE, OUTSIDE_CLIP_SLATE, OUTSIDE_SLATE, programState, type ProgramState } from "../components/ProgramMonitor";
import { DropLines, SongMapHead, SongMapStrip } from "../components/SongMap";
import { useSongMapUi } from "../components/useSongMapUi";
import Timeline, { type MasterState } from "../components/Timeline";
import TimelineSide, { sidePrimary, type SongMaybeActions } from "../components/TimelineSide";
import DropsPanel, { DropsTour, dropsUsable } from "../components/DropsPanel";
import { dropsProgress, dropsTodo, foundList, openSuggestions } from "../lib/dropsWalk";
import { plural } from "../lib/editPanel";
import { edits, PAUSED, snapDownbeat } from "../lib/songMapEdit";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { NextStepButton } from "../shell/NextStep";
import { Panel, PanelNote, StepNote } from "../ui/Panel";
import { Switch } from "../ui/Switch";
import { WaitingSync } from "../components/IssueList";
import Transport, { type VideoView } from "../components/Transport";
import RoomAudition from "../components/RoomAudition";
import { shownRoom } from "../lib/roomSound";
import { placedSounds, useRoomRow } from "../lib/useRoomSound";
import { ResetRows, ShowSwitches } from "../components/TransportExtras";
import { LayoutChoices, SideRail, SideSlot, VideoRail } from "../components/Workspace";
import { Divider } from "../ui/Divider";
import { EdgeDragContext } from "../lib/edgeDrag";
import { autoHeadW, nameFloors } from "../components/Lane";
import { cameraGroup, FOLDED_PX, isFolded, RULER_PX, rowsShown, scaleToSlider, sliderToScale, useLaneSizes } from "../lib/laneSizes";
import { MAIN_MIN_W, SIDE_W, TIMELINE_MIN_H, VIDEO_H, useWorkspaceLayout, videoMax, workRows } from "../lib/useWorkspaceLayout";
import { useSongMapEditing } from "../lib/useSongMapEditing";
import { useColour } from "../lib/colour";
import { useColourStage } from "../lib/useColourStage";
import { ColourPanel } from "../components/colour/ColourPanel";
import { StageBar, StageCameras, StageOver, StageScopes, type StageCamera } from "../components/colour/Stage";
import { ColourClockContext, LiveColourContext, liveColours, placeColours } from "../lib/liveColour";
import VideoGrid, { type VideoEvents } from "../components/VideoGrid";
import { failedSyncTargets } from "../lib/attention";
import { MasterClock, type AudioLike } from "../lib/clock";
import { cameraColor, cameraNumber, cameraReuses, shotAt } from "../lib/edit";
import { coverageFraction, footageIn, placedBlocks } from "../lib/editPanel";
import { freshChange, redoSide, undoSide } from "../lib/history";
import type { AnalysisData, Clip, EditRange, EffectivePart, Grid, Shot } from "../api/types";
import type { MonitorView } from "../lib/useVerticalMonitor";
import type { FrameFn } from "../lib/useProgramEffects";
import { NO_SELECTION_SAY, shotsIn, useEditActions } from "../lib/useEditActions";
import { cutTarget, extendBy, rangeSelection, shotSelection, type EditSelection } from "../lib/editSelection";
import { ENGINE_DOWN, partSpec, specFor } from "../lib/clipBank";
import { useClipBank } from "../lib/useClipBank";
import { useExport } from "../lib/useExport";
import { useClips } from "../lib/useClips";
import { clipsStepDone } from "../lib/clipsStep";
import { clipBounds } from "../lib/clipHandles";
import { beatPeriod, COPY, songAt, songName, type Selection } from "../lib/songMap";
import { useEdit } from "../lib/useEdit";
import { useFxPreview, useProgramEffects, useProgramFx } from "../lib/useProgramEffects";
import { PlaybackController, type Follower, type FollowerVideo } from "../lib/playback";
import { controlKeeps, isTyping } from "../lib/shortcuts";
import { useSetTimelineStatus } from "../lib/timelineStatus";
import { useOpenClipId, type TimelineStep } from "../lib/timelineStep";
import { stepRows } from "../lib/stepRows";
import { topLayerOpen } from "../ui/layers";
import { summaryCounts } from "../lib/syncReview";
import {
  activeBlock,
  cameraCountKey,
  clampView,
  coverageEdges,
  followView,
  gateText,
  laneData,
  minSpan,
  nextEdge,
  panBy,
  signedTimecode,
  sliderToSpan,
  spanToSlider,
  throttle,
  timelineExtent,
  zoomAt,
  type LaneInfo,
  type View,
} from "../lib/timeline";
import { musicOfflineText } from "../lib/missing";
import { useMasterPeaks } from "../lib/useMasterPeaks";
import { useProjectCore, useProjectJobs } from "../lib/useProject";

/**
 * Followers seek at most this often while he drags the playhead. Measured on #014 with every camera showing: 50 gives
 * 20 to 25 pictures a second (100 gave 14); under it no more are shown, only more seeks dropped half way.
 */
const SCRUB_THROTTLE_MS = 50;
const J_BACK_S = 5;
const ZOOM_STEP = 2;
const DEFAULT_FPS = { num: 30, den: 1 };
const NO_SHOTS: never[] = [];
const sameEdge = (a: HeldEdge, b: HeldEdge) => a.edge === b.edge && Math.abs(a.from - b.from) < 1e-3;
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

type Caption = ProgramState["caption"];
const sameCaption = (a: Caption, b: Caption) =>
  a === b ||
  (!!a && !!b && a.number === b.number && a.color === b.color && a.reuse === b.reuse && a.label === b.label && a.role === b.role && a.suffix === b.suffix && a.locked === b.locked);
/** field by field (it was a JSON.stringify of the caption per frame) */
const sameProgram = (a: ProgramState | null, b: ProgramState | null) =>
  a === b ||
  (!!a && !!b && a.shot === b.shot && a.cameraId === b.cameraId && a.slate === b.slate && a.still?.recId === b.still?.recId && a.still?.t === b.still?.t && sameCaption(a.caption, b.caption));

/** camera id -> the recording under the playhead, as one string: it changes only where a recording starts or ends */
function activeKeyAt(lanes: LaneInfo[], t: number): string {
  let k = "";
  for (const l of lanes) k += `${l.camera.id}=${activeBlock(l.blocks, t)?.recId ?? ""}|`;
  return k;
}
function parseActive(key: string): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const part of key.split("|")) {
    const [cam, rec] = part.split("=");
    if (cam) out[cam] = rec || null;
  }
  return out;
}
/** Program mode lets these recordings play (audit U4): the one on air and the next cut's, this far ahead */
const NEXT_CUT_LEAD_S = 1;

// One adapter per element: the controller compares followers by element identity.
const adapters = new WeakMap<HTMLMediaElement, FollowerVideo>();

/**
 * A follower <video> as the controller sees it. play() is fire-and-forget: a play interrupted by a
 * pause or a seek rejects, and the next tick simply asks again.
 */
function mediaAdapter(el: HTMLMediaElement): FollowerVideo {
  let a = adapters.get(el);
  if (!a) {
    a = {
      get currentTime() {
        return el.currentTime;
      },
      set currentTime(v: number) {
        el.currentTime = v;
      },
      get playbackRate() {
        return el.playbackRate;
      },
      set playbackRate(v: number) {
        el.playbackRate = v;
      },
      get paused() {
        return el.paused;
      },
      get seeking() {
        return el.seeking;
      },
      play: () => void el.play()?.catch(() => {}),
      pause: () => el.pause(),
    };
    adapters.set(el, a);
  }
  return a;
}

/** The master <audio> as the clock sees it: play() hands back its promise, so a refusal is reported. */
function audioAdapter(el: HTMLAudioElement): AudioLike {
  return {
    get currentTime() {
      return el.currentTime;
    },
    set currentTime(v: number) {
      el.currentTime = v;
    },
    get paused() {
      return el.paused;
    },
    get ended() {
      return el.ended;
    },
    get duration() {
      return el.duration;
    },
    play: () => el.play(),
    pause: () => el.pause(),
  };
}

/**
 * Stop a media element downloading once it leaves the page. Checked a moment later, and only if it really left:
 * React's StrictMode (the dev server) detaches every ref once and attaches it again to the same element, and
 * dropping `src` then left every picture blank in dev.
 */
function release(el: HTMLMediaElement) {
  queueMicrotask(() => {
    if (el.isConnected) return;
    el.pause();
    el.removeAttribute("src");
    el.load();
  });
}

/** P with a clip open: the monitor stays vertical */
export const CLIP_VIEW_NOTE = "With a clip open the picture stays upright. Go to Cuts to see every camera.";
/** Fit: the clip shows all of the picture */
const NOTHING_TO_FRAME = "All of the picture shows, so there's nothing to frame.";
/** the Framing section's note while the monitor shows no picture to drag */
const FRAMING_HINT = "Drag the picture, or use the arrows. Set once per camera; nudge single cuts from the cut.";

/** The one Timeline screen; `step` is the route it is shown under (Drops, Cuts, Motion, Export or Clips). */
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
  // by value: lanes are recomputed on every job event, and a new extent object must not move the clock
  const rawExtent = timelineExtent(masterDuration, lanes);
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

  // ---- clock: the master audio inside the master, a virtual clock over camera pre-roll and tail ----
  const [clock] = useState(() => new MasterClock(null, { masterDuration, extent, frameS: frame }));
  const [controller] = useState(() => new PlaybackController(clock, []));
  useEffect(() => clock.setBounds(masterDuration, extent), [clock, masterDuration, extent]);
  const audio = useRef<HTMLAudioElement | null>(null);
  const audioRef = useCallback(
    (el: HTMLAudioElement | null) => {
      if (audio.current && audio.current !== el) release(audio.current);
      audio.current = el;
      clock.setAudio(el ? audioAdapter(el) : null);
    },
    [clock],
  );

  // the playhead lives outside React state (audit U1): a frame of playback renders only what reads it
  const [playhead] = useState(() => new PlayheadStore(0));
  const [playing, setPlaying] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [masterBuffering, setMasterBuffering] = useState(false);
  /** The audio refused to play (a hand-over or a press of Play): the clock stopped; say so. */
  const [playError, setPlayError] = useState(false);
  const [spoken, setSpoken] = useState("");
  const spokenFlip = useRef(false);
  /** "Paused on Cam 2, DJ face." in Program mode; null otherwise (set below, read by pause) */
  const pausedText = useRef<() => string | null>(() => null);
  const speak = useCallback((text: string) => {
    // a zero-width toggle makes the same text re-read
    spokenFlip.current = !spokenFlip.current;
    setSpoken(text + (spokenFlip.current ? "\u200b" : ""));
  }, []);

  // ---- followers: one <video> per recording with a proxy, registered by the grid ----
  const videos = useRef(new Map<string, HTMLVideoElement>());
  /** and those played from their own files, until their preview is made */
  const originals = useRef(new Map<string, FollowerVideo>());
  const followerInputs = useRef({ lanes, sync: project.sync });
  followerInputs.current = { lanes, sync: project.sync };
  const rebuildFollowers = useCallback(() => {
    const { lanes: ls, sync } = followerInputs.current;
    const list: Follower[] = [];
    for (const l of ls)
      for (const b of l.blocks) {
        const el = videos.current.get(b.recId);
        const video = el ? mediaAdapter(el) : originals.current.get(b.recId);
        const s = sync[b.recId];
        const rec = l.camera.recordings.find((r) => r.id === b.recId);
        if (video && s && rec) list.push({ recId: b.recId, sync: s, duration: rec.duration_s, video });
      }
    // only new elements and changed mappings are put on their frame; an unchanged list touches nothing
    controller.setFollowers(list);
  }, [controller]);
  useEffect(() => rebuildFollowers(), [lanes, project.sync, rebuildFollowers]);
  const events = useMemo<VideoEvents>(
    () => ({
      register: (recId, el) => {
        const before = videos.current.get(recId);
        if (el) videos.current.set(recId, el);
        else {
          videos.current.delete(recId);
          if (before) release(before);
        }
        rebuildFollowers();
      },
      registerOriginal: (recId, player) => {
        if (player) originals.current.set(recId, player);
        else originals.current.delete(recId);
        rebuildFollowers();
      },
      onSeeked: (recId) => controller.onSeeked(recId),
    }),
    [controller, rebuildFollowers],
  );

  // ---- a clip open (Clips, /p/:id/clips/:clipId): its own edit, and a timeline of just that clip ----
  const openClipId = useOpenClipId();
  const clipOpen = step === "clips" && !!openClipId;
  const setEdit = useEdit(project.id);
  const clipEdit = useEdit(project.id, clipOpen ? openClipId : null, clipOpen);
  const clipsHook = useClips(project.id);
  const editSpan = clipEdit.view?.clip;
  const openSpan = !clipOpen ? null : editSpan && editSpan.id === openClipId ? editSpan : (clipsHook.clips.find((c) => c.id === openClipId) ?? null);
  /** the address names a clip that isn't there: its panel says so, and there are no cuts to ask for again */
  const clipGone = clipOpen && clipsHook.status === "ready" && !clipsHook.clips.some((c) => c.id === openClipId);
  const openStart = openSpan?.start ?? null;
  const openEnd = openSpan?.end ?? null;
  /** what the timeline covers: the clip and a little either side of it, else the whole set */
  const range = useMemo<View>(() => (openStart !== null && openEnd !== null ? clipBounds({ start: openStart, end: openEnd }, extent) : extent), [openStart, openEnd, extent]);
  /** 0:00 on the ruler and the transport: the clip's start (on a frame), else the set's */
  const clockFrom = openStart === null ? 0 : Math.round(openStart / frame) * frame;

  // ---- view: null = fit the whole set, or the whole clip ----
  const [widthPx, setWidthPx] = useState(0);
  const [explicitView, setExplicitView] = useState<View | null>(null);
  // memoised: the EDIT lane skips a render when only the playhead moved
  const view = useMemo(() => (explicitView ? clampView(explicitView, range) : range), [explicitView, range]);
  const minS = minSpan(widthPx, fps);
  const [following, setFollowing] = useState(true);
  const live = useRef({ view, extent: range, minS, playing, masterDuration, frame, following });
  live.current = { view, extent: range, minS, playing, masterDuration, frame, following };
  /** Updates `live` at once too, so keys pressed before the next render (auto-repeat) build on each other. */
  const applyView = useCallback((v: View | null) => {
    live.current.view = v ?? live.current.extent;
    setExplicitView(v);
  }, []);
  // a clip opens whole; leaving it puts the set's own view back where it was
  const setsView = useRef<View | null>(null);
  const viewedClip = useRef<string | null>(null);
  useLayoutEffect(() => {
    const id = clipOpen ? openClipId : null;
    if (viewedClip.current === id) return;
    const from = viewedClip.current;
    viewedClip.current = id;
    if (id && !from) setsView.current = explicitView;
    applyView(id ? null : setsView.current);
    // only when a clip opens, changes or closes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clipOpen, openClipId]);
  // effects are written to the program tiles' elements from the same tick, never through state
  const fx = useProgramFx();
  /** the open clip (its span and fade out): playback loops inside it and the master plays at its export's level */
  const clipPlay = useRef<ClipTimes | null>(null);
  /** Show phone buttons (F): the vertical monitor's guide, off by default */
  const [phoneGuide, setPhoneGuide] = useState(false);
  const setGain = useCallback(
    (x: number) => {
      const el = audio.current;
      if (!el) return;
      const c = clipPlay.current;
      const g = c ? clipMasterGain(x, c, frame) : 1;
      if (Math.abs(el.volume - g) > 1e-4) el.volume = g;
    },
    [frame],
  );
  const applyT = useCallback(
    (x: number) => {
      playhead.set(x);
      fx.tick(x);
      setGain(x);
    },
    [fx, setGain, playhead],
  );
  const setFollow = useCallback((on: boolean) => {
    live.current.following = on;
    setFollowing(on);
  }, []);

  const zoomAround = useCallback(
    (factor: number, anchorT: number) => {
      const k = live.current;
      applyView(zoomAt(k.view, factor, anchorT, k.extent, k.minS));
    },
    [applyView],
  );
  const zoomAtPlayhead = useCallback(
    (factor: number) => {
      const k = live.current;
      const t = playhead.get();
      const anchor = t >= k.view.start && t <= k.view.end ? t : (k.view.start + k.view.end) / 2;
      zoomAround(factor, anchor);
    },
    [zoomAround, playhead],
  );
  const pan = useCallback(
    (dt: number) => {
      setFollow(false); // a manual pan stops auto-follow until the next play or the Playhead pill
      applyView(panBy(live.current.view, dt, live.current.extent));
    },
    [applyView, setFollow],
  );
  const fit = useCallback(() => applyView(null), [applyView]);
  const followNow = useCallback(() => {
    setFollow(true);
    const k = live.current;
    const span = k.view.end - k.view.start;
    const t = playhead.get();
    applyView(clampView({ start: t - span / 2, end: t + span / 2 }, k.extent));
  }, [applyView, setFollow, playhead]);

  /** stops the Export step's intro / outro preview (set below, once the export view is known) */
  const stopPreview = useRef<() => void>(() => {});

  // ---- seeking: anywhere in the extent (cameras run before and after the master) ----
  const seekTo = useCallback(
    (x: number) => {
      stopPreview.current(); // a seek of his own ends a playing intro / outro (its next frame would undo it)
      const { start, end } = live.current.extent;
      controller.seek(Math.min(end, Math.max(start, x)));
      const target = clock.currentTime;
      applyT(target);
      // a jump (End, an edge, a block) off screen brings the view along
      const next = followView(live.current.view, target, live.current.extent);
      if (next) applyView(next);
    },
    [controller, clock, applyT, applyView],
  );
  const scrubThrottle = useMemo(() => throttle((x: number) => controller.seekFollowers(x), SCRUB_THROTTLE_MS), [controller]);
  useEffect(() => () => scrubThrottle.cancel(), [scrubThrottle]);

  // ---- play / pause; the rAF loop runs only while playing ----
  const raf = useRef(0);
  const stopLoop = useCallback(() => {
    cancelAnimationFrame(raf.current);
    raf.current = 0;
    setPlaying(false);
    live.current.playing = false;
    controller.tick(); // pauses the followers
    controller.seekFollowers(clock.currentTime); // and lands them on the exact frame
    applyT(clock.currentTime);
    setMasterBuffering(false);
  }, [controller, clock, applyT]);
  const onFrame = useCallback(() => {
    clock.update();
    if (!clock.running) {
      stopLoop(); // reached the end of the extent, or the audio refused to play
      return;
    }
    const back = clipPlay.current ? loopTime(clock.currentTime, clipPlay.current) : null;
    if (back !== null) controller.seek(back); // a clip loops from its start
    controller.setFocus(focusAt.current(clock.currentTime));
    controller.tick();
    const now = clock.currentTime;
    applyT(now);
    if (live.current.following) {
      const next = followView(live.current.view, now, live.current.extent);
      if (next) applyView(next);
    }
    raf.current = requestAnimationFrame(onFrame);
  }, [clock, controller, applyT, applyView, stopLoop]);

  const playBlocked =
    master === "unset"
      ? "Add the music to play."
      : master === "offline"
        ? musicOfflineText(project)
        : loadError
          ? "Couldn't load the music."
          : null;
  const play = useCallback(() => {
    stopPreview.current(); // the set takes over from a playing intro / outro
    if (playBlocked || live.current.playing) return;
    setPlayError(false);
    if (clock.currentTime >= live.current.extent.end - 1e-3) seekTo(live.current.extent.start);
    const c = clipPlay.current;
    if (c && (clock.currentTime < c.start || clock.currentTime >= c.end - 1e-3)) seekTo(c.start); // a clip plays inside itself
    clock.play();
    setFollow(true);
    setPlaying(true);
    live.current.playing = true;
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(onFrame);
  }, [playBlocked, clock, seekTo, setFollow, onFrame]);
  /** `announce` false: a scrub is not a pause the user asked for */
  const pause = useCallback((announce = true) => {
    const wasPlaying = live.current.playing;
    clock.pause();
    stopLoop();
    const text = wasPlaying && announce ? pausedText.current() : null; // camera switches are not announced while playing; pausing says where it stopped
    if (text) speak(text);
  }, [clock, stopLoop, speak]);
  const toggle = useCallback(() => (live.current.playing ? pause() : play()), [play, pause]);
  // the project's drive is gone: the screen is put away, and nothing plays behind the page that says so
  useEffect(() => {
    if (offline) pause(false);
  }, [offline, pause]);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  const resumeAfterScrub = useRef(false);
  const onScrub = useCallback(
    (x: number, phase: "start" | "move" | "end") => {
      if (phase === "start") {
        stopPreview.current();
        resumeAfterScrub.current = live.current.playing;
        if (live.current.playing) pause(false);
        seekTo(x);
      } else if (phase === "move") {
        clock.currentTime = x;
        applyT(clock.currentTime);
        scrubThrottle.call(clock.currentTime);
      } else {
        scrubThrottle.cancel();
        seekTo(x);
        if (resumeAfterScrub.current) play();
        resumeAfterScrub.current = false;
      }
    },
    [seekTo, clock, applyT, scrubThrottle, pause, play],
  );

  // an edge drag moves the playhead with it (the picture shows the frame at the edge) and draws a guide line
  const [dragGuide, setDragGuide] = useState<number | null>(null);
  const nameFloor = useCallback((headW: number | null) => nameFloors(lanes, headW ?? autoHeadW(lanes)), [lanes]);
  const laneSizes = useLaneSizes(project.id, nameFloor);
  const edgeDragAt = useRef<number | null>(null);
  /** where the playhead was when the drag began: a cancelled one puts it back */
  const edgeDragFrom = useRef(0);
  const onEdgeDrag = useCallback(
    (x: number | null, cancelled = false) => {
      if (x === null) {
        const last = edgeDragAt.current;
        edgeDragAt.current = null;
        setDragGuide(null);
        if (last === null) return;
        scrubThrottle.cancel();
        seekTo(cancelled ? edgeDragFrom.current : last);
        if (resumeAfterScrub.current) play();
        resumeAfterScrub.current = false;
        return;
      }
      if (edgeDragAt.current === null) {
        stopPreview.current();
        edgeDragFrom.current = playhead.get();
        resumeAfterScrub.current = live.current.playing;
        if (live.current.playing) pause(false);
      }
      edgeDragAt.current = x;
      setDragGuide(x);
      clock.currentTime = x;
      applyT(clock.currentTime);
      scrubThrottle.call(clock.currentTime);
    },
    [seekTo, clock, applyT, scrubThrottle, pause, play, playhead],
  );

  useEffect(() => {
    const el = audio.current;
    if (!el) return;
    const onPause = () => {
      if (clock.externalPause()) stopLoop();
    };
    const onError = () => {
      setLoadError(true);
      if (live.current.playing) pause();
    };
    const onLoaded = () => setLoadError(false);
    const onWaiting = () => live.current.playing && setMasterBuffering(true);
    const onFlowing = () => setMasterBuffering(false);
    const onPlaying = () => clock.onAudioPlaying();
    el.addEventListener("pause", onPause);
    el.addEventListener("error", onError);
    el.addEventListener("loadedmetadata", onLoaded);
    el.addEventListener("waiting", onWaiting);
    el.addEventListener("playing", onPlaying);
    for (const ev of ["playing", "canplay", "seeked"]) el.addEventListener(ev, onFlowing);
    return () => {
      el.removeEventListener("pause", onPause);
      el.removeEventListener("error", onError);
      el.removeEventListener("loadedmetadata", onLoaded);
      el.removeEventListener("waiting", onWaiting);
      el.removeEventListener("playing", onPlaying);
      for (const ev of ["playing", "canplay", "seeked"]) el.removeEventListener(ev, onFlowing);
    };
  }, [master, clock, stopLoop, pause]);
  useEffect(() => {
    clock.onPlayError = () => {
      stopLoop();
      setPlayError(true);
    };
    return () => {
      clock.onPlayError = null;
    };
  }, [clock, stopLoop]);
  const retryLoad = useCallback(() => {
    setLoadError(false);
    audio.current?.load();
  }, []);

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
  // Export is done when the engine says the written project still matches the edit; the view is read
  // on load (for the ✓), on entering the step, and on changes only while on it or while the ✓ shows
  const exportHook = useExport(project.id, step === "export" || step === "colour");
  // the match and the look, drawn over every preview on this screen
  const colour = useColour(project.id, exportHook.view);
  const onColour = step === "colour";
  const coloured = useMemo(() => liveColours(project.id, colour.view, onColour), [project.id, colour.view, onColour]);
  const liveColour = useMemo(() => placeColours(coloured, shots, step === "export"), [coloured, shots, step]);
  const exportDone = exportHook.view && (exportHook.view.done || !!exportHook.view.video_done || !!exportHook.view.editor_done);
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
    [preview, pause, showFades],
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
    [applyView],
  );
  /**
   * The selection on the EDIT lane: one shot or a range of whole shots, by time (lib/editSelection).
   * Task 9 reads it for the shot / range inspector and the ⇧L, ⇧R and 1–9 keys.
   */
  const [editSel, setEditSel] = useState<EditSelection | null>(null);
  const [pref, setPref] = useState<{ id: string; v: VideoView | null }>(() => ({ id: project.id, v: readViewPref(project.id) }));
  if (pref.id !== project.id) setPref({ id: project.id, v: readViewPref(project.id) }); // another project: read its choice once
  const stored = pref.id === project.id ? pref.v : null;
  // a clip open turns the monitor vertical (Program, what Premiere gets); the stored choice comes back when it closes
  const videoView: VideoView = hasEdit ? (clipOpen ? "program" : (stored ?? "program")) : "cameras";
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
  const airSelect = useCallback(
    (x: number) => {
      if (!clipOpen || !programLive) return null;
      const p = programAt(x);
      return p.cameraId ? p.shot : null;
    },
    [clipOpen, programLive, programAt],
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

  // ---- song map: analysis, state, selection, edits and their keys (lib/useSongMapEditing) ----
  const map = useSongMapEditing({
    project, engineLost: readOnly, masterSet: master !== "unset", seekTo, play, now: playhead.get, playing: () => live.current.playing, playhead,
  });

  const { ms, setSelection } = map;
  const mapData = ms.data;
  // A project opens where the music starts, not on the silence before it (two minutes of it on one real set):
  // once a project, and only while the playhead is still at the very start, so a seek of the user's own stands.
  const openedAt = useRef<string | null>(null);
  const leftAt = useContext(LeftAtContext);
  const musicStart = mapData?.grid_stats?.music_start ?? null;
  useEffect(() => {
    if (musicStart === null || openedAt.current === project.id) return;
    openedAt.current = project.id;
    if (playhead.get() !== 0 || clipOpen) return;
    const back = leftAt.get(project.id);
    if (back) seekTo(back);
    else if (musicStart > 1) seekTo(musicStart);
  }, [musicStart, project.id, playhead, seekTo, clipOpen, leftAt]);
  // back from Import or Sync: where the playhead was
  useEffect(() => () => void leftAt.set(project.id, playhead.get()), [project.id, playhead, leftAt]);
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
    [setFollow],
  );
  const panView = useCallback((dt: number) => applyView(panBy(live.current.view, dt, live.current.extent)), [applyView]);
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
      if (want !== stepRef.current) navigate(`/p/${project.id}/${want}`, { replace: true });
    },
    [navigate, project.id],
  );
  const [clipFocus, setClipFocus] = useState<{ id: string | null; token: number }>({ id: null, token: 0 });
  /** the clip whose span the panel shows: valid while the selection is the one it was made with */
  const [curClip, setCurClip] = useState<{ id: string; e: EditSelection | null; m: Selection | null } | null>(null);
  const clipLive = useRef({ shots, hasEdit, editSel, mapSel: map.selection });
  clipLive.current = { shots, hasEdit, editSel, mapSel: map.selection };
  const curValid = !!curClip && curClip.e === editSel && curClip.m === map.selection;
  /**
   * Focus to move once a step is shown (a step change renders a beat later than the key or click that asked for it):
   * `clip` a row of the Clips list (null: the first), absent: into the panel ⇧C showed.
   */
  const [pendingFocus, setPendingFocus] = useState<{ clips: boolean; clip?: string | null } | null>(null);
  const showClip = useCallback(
    (id: string) => {
      goClips(true);
      setPendingFocus({ clips: true, clip: id });
    },
    [goClips],
  );
  const clipBank = useClipBank({
    clips: clipsHook,
    data: mapData ?? null,
    frame,
    engineLost: readOnly,
    speak,
    onRow: (id) => setCurClip({ id, e: clipLive.current.editSel, m: clipLive.current.mapSel }),
    show: showClip,
    currentId: curValid ? curClip.id : null,
  });
  const clipUi = clipBank.ui;
  /** Jump to: the playhead to the clip's start, and its span selected (whole shots on the EDIT lane when there is an edit; else the covering parts) */
  const jumpToClip = useCallback(
    (c: Clip) => {
      seekTo(c.start);
      const k = clipLive.current;
      const first = k.shots[0];
      const last = k.shots[k.shots.length - 1];
      if (k.hasEdit && first && c.end > first.start && c.start < last.end) {
        const sel = rangeSelection(k.shots, c.start, Math.max(c.start, c.end - 1e-3));
        selectShots(sel);
        setCurClip({ id: c.id, e: sel, m: null });
      } else if (!k.hasEdit) {
        const sel: Selection = { kind: "range", t: c.start, t2: Math.max(c.start, c.end - 1e-3) };
        setSelection(sel);
        setCurClip({ id: c.id, e: null, m: sel });
      }
    },
    [seekTo, selectShots, setSelection],
  );
  /** Show in full set: Cuts, at the clip, with its part of the set selected */
  const showInSet = useCallback(
    (c: Clip) => {
      jumpToClip(c);
      navigate(`/p/${project.id}/cuts`);
    },
    [jumpToClip, navigate, project.id],
  );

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
  // a cut whose edges a shot op moved (length, split, merge, a moved edge) stays selected: the selection follows the cut at its start
  const opTick = actions.opTick;
  const shotsNow = useRef(shots);
  shotsNow.current = shots;
  /** which end of the selected cut stays put through the next shot op: its end when its start edge was dragged */
  const followEdge = useRef<"start" | "end">("start");
  /** a dragged edge drawn where it was dropped until the engine answers */
  const [heldEdges, setHeldEdges] = useState<HeldEdge[]>(NO_SHOTS);
  const heldNow = useRef(heldEdges);
  const holdEdges = useCallback((all: HeldEdge[]) => setHeldEdges((heldNow.current = [...all])), []);
  const holdEdge = useCallback((h: HeldEdge) => holdEdges([...heldNow.current.filter((x) => !sameEdge(x, h)), h]), [holdEdges]);
  /** the edge move on its way: where it goes, and where the steps pressed since would have it (one more save, when it is answered) */
  const edgeOut = useRef<(HeldEdge & { of: string | null; want: number }) | null>(null);
  /** edges dropped while another change of the cuts was on its way: each is sent when the one before it is answered (`in`: a time in its cut whatever that one did) */
  const edgeNext = useRef<(HeldEdge & { in: number })[]>([]);
  /** whose cuts these are: an open clip's, or the set's (null) */
  const edgesOf = clipOpen ? openClipId : null;
  const edgesOfNow = useRef(edgesOf);
  edgesOfNow.current = edgesOf;
  const sendEdge = useRef<(edge: "start" | "end", from: number, to: number) => void>(() => undefined);
  const sendNext = useRef(() => {});
  const editSelNow = useRef(editSel);
  editSelNow.current = editSel;
  useEffect(() => {
    if (!opTick) return;
    const by = followEdge.current;
    followEdge.current = "start";
    const out = edgeOut.current;
    edgeOut.current = null;
    holdEdges(edgeNext.current);
    let sent = false;
    const was = editSelNow.current;
    if (out && out.of === edgesOfNow.current && was?.kind === "shot" && Math.abs(out.want - out.to) > 1e-6) {
      const at = shotAt(shotsNow.current, by === "end" ? was.end - 1e-6 : was.start + 1e-6);
      const cut = at && shotSelection(at, shotsNow.current);
      if (cut && Math.abs(cut[out.edge] - out.want) > 1e-6) {
        sendEdge.current(out.edge, cut[out.edge], out.want);
        sent = true;
      }
    }
    if (!sent) sendNext.current();
    setEditSel((sel) => {
      if (sel?.kind !== "shot") return sel;
      const at = shotAt(shotsNow.current, by === "end" ? sel.end - 1e-6 : sel.start + 1e-6);
      return at && (Math.abs(at.start - sel.start) > 1e-6 || Math.abs(at.end - sel.end) > 1e-6) ? shotSelection(at, shotsNow.current) : sel;
    });
  }, [opTick, holdEdges]);
  // a refused or failed op ticks nothing: the next op follows the cut's start again, and a held edge goes back
  const opFailed = actions.opFail;
  const saveFailed = actions.saveFail;
  // said on the Motion row, not the Cuts row above it
  const motionFailed = actions.fxSave && !!saveFailed && edit.errorKind === "change";
  useEffect(() => {
    if (!opFailed && !saveFailed) return;
    followEdge.current = "start";
    edgeOut.current = null;
    // refused: the next one may still do. Not saved: the engine is away, so they go back too
    if (saveFailed) edgeNext.current = [];
    holdEdges(edgeNext.current);
    if (opFailed) sendNext.current();
  }, [opFailed, saveFailed, holdEdges]);
  // another clip (or the set) is open: the edge on its way is not one of its cuts'
  useEffect(() => {
    followEdge.current = "start";
    edgeOut.current = null;
    edgeNext.current = [];
    holdEdges(NO_SHOTS);
  }, [edgesOf, holdEdges]);
  // every clip's edit is one side of the history: the open one's steps and the closed ones' kept steps; undo takes
  // the newest of their tops, redo the oldest
  const bankIds = new Set(clipsHook.clips.map((c) => c.id));
  const clipTops = [
    ...(openClipId && clipOpen ? [{ clipId: openClipId, undoAt: clipEdit.undoAt, redoAt: clipEdit.redoAt, undoLabel: clipEdit.undoLabel, redoLabel: clipEdit.redoLabel }] : []),
    ...clipEdit.parked.filter((p) => bankIds.has(p.clipId)),
  ];
  const ceUndoTop = clipTops.reduce<(typeof clipTops)[number] | null>((a, b) => (b.undoAt !== null && (a === null || b.undoAt > a.undoAt!) ? b : a), null);
  const ceRedoTop = clipTops.reduce<(typeof clipTops)[number] | null>((a, b) => (b.redoAt !== null && (a === null || b.redoAt < a.redoAt!) ? b : a), null);
  const tops = {
    mapUndo: map.edits.undoAt, mapRedo: map.edits.redoAt, editUndo: setEdit.undoAt, editRedo: setEdit.redoAt, clipsUndo: clipsHook.undoAt, clipsRedo: clipsHook.redoAt,
    exportUndo: exportHook.tops.undoAt, exportRedo: exportHook.tops.redoAt, clipEditUndo: ceUndoTop?.undoAt ?? null, clipEditRedo: ceRedoTop?.redoAt ?? null,
    framingUndo: clipOpen ? framing.undoAt : null, framingRedo: clipOpen ? framing.redoAt : null,
    settingsUndo: settings.undoAt, settingsRedo: settings.redoAt,
  };
  const uSide = undoSide(tops);
  const rSide = redoSide(tops);
  const stepEdit = (dir: "undo" | "redo") => {
    if (setActions.blocked) return speak(setActions.blocked);
    const label = dir === "undo" ? setEdit.undoLabel : setEdit.redoLabel;
    void (dir === "undo" ? setEdit.undo() : setEdit.redo()).then((ok) => ok && speak(`${dir === "undo" ? "Undid" : "Redid"}: ${label}.`));
  };
  const stepClipEdit = (dir: "undo" | "redo") => {
    const top = dir === "undo" ? ceUndoTop : ceRedoTop;
    if (!top) return;
    const label = dir === "undo" ? top.undoLabel : top.redoLabel;
    const said = (ok: boolean) => {
      if (!ok) return;
      speak(`${dir === "undo" ? "Undid" : "Redid"}: ${label}.`);
      void clipsHook.refetch(); // a restore can move the clip's span: the bank's row follows
    };
    if (top.clipId !== (clipOpen ? openClipId : null)) {
      // a closed clip's step goes through that clip's own edit routes
      if (readOnly) return speak(ENGINE_DOWN);
      const name = clipsHook.clips.find((c) => c.id === top.clipId)?.name;
      return void clipEdit.stepParked(top.clipId, dir).then((ok) => {
        if (ok === "half")
          return speak(`${dir === "undo" ? "Undid" : "Redid"} only half of “${label ?? "the last change"}”${name ? ` in “${name}”` : ""}: Motion changed, the cuts may not have. Open the clip and try again.`);
        if (ok) {
          speak(`${dir === "undo" ? "Undid" : "Redid"}: ${label}${name ? ` in “${name}”` : ""}.`);
          return void clipsHook.refetch();
        }
        speak(`Couldn't ${dir} “${label ?? "the last change"}”${name ? ` in “${name}”` : ""}. Open the clip and try again.`);
      });
    }
    if (clipActions.blocked) return speak(clipActions.blocked);
    void (dir === "undo" ? clipEdit.undo() : clipEdit.redo()).then(said);
  };
  const stepFraming = (dir: "undo" | "redo") => {
    if (readOnly) return speak(ENGINE_DOWN);
    const label = dir === "undo" ? framing.undoLabel : framing.redoLabel;
    void (dir === "undo" ? framing.undo() : framing.redo()).then((ok) => ok && speak(`${dir === "undo" ? "Undid" : "Redid"}: ${label}.`));
  };
  const stepClips = (dir: "undo" | "redo") => {
    if (readOnly) return speak(ENGINE_DOWN);
    const label = dir === "undo" ? clipsHook.undoLabel : clipsHook.redoLabel;
    void (dir === "undo" ? clipsHook.undo() : clipsHook.redo()).then((ok) => ok && speak(`${dir === "undo" ? "Undid" : "Redid"}: ${label}.`));
  };
  const stepExport = (dir: "undo" | "redo") => {
    if (readOnly) return speak(ENGINE_DOWN);
    const label = dir === "undo" ? exportHook.tops.undoLabel : exportHook.tops.redoLabel;
    void (dir === "undo" ? exportHook.undo() : exportHook.redo()).then((ok) => ok && speak(`${dir === "undo" ? "Undid" : "Redid"}: ${label}.`));
  };
  const stepSettings = (dir: "undo" | "redo") => {
    if (readOnly) return speak(ENGINE_DOWN);
    const label = dir === "undo" ? settings.undoLabel : settings.redoLabel;
    void (dir === "undo" ? settings.undo() : settings.redo()).then((ok) => ok && speak(`${dir === "undo" ? "Undid" : "Redid"}: ${label}.`));
  };
  const histFns = useRef({ undo: () => {}, redo: () => {} });
  const steppers = { edit: stepEdit, clipEdit: stepClipEdit, framing: stepFraming, clips: stepClips, export: stepExport, settings: stepSettings, map: (dir: "undo" | "redo") => void (dir === "undo" ? map.edits.undo() : map.edits.redo()) };
  histFns.current = {
    undo: () => uSide && steppers[uSide]("undo"),
    redo: () => rSide && steppers[rSide]("redo"),
  };
  const labels = {
    edit: [setEdit.undoLabel, setEdit.redoLabel], clipEdit: [ceUndoTop?.undoLabel ?? null, ceRedoTop?.redoLabel ?? null], framing: [framing.undoLabel, framing.redoLabel],
    clips: [clipsHook.undoLabel, clipsHook.redoLabel], export: [exportHook.tops.undoLabel, exportHook.tops.redoLabel], settings: [settings.undoLabel, settings.redoLabel], map: [map.edits.undoLabel, map.edits.redoLabel],
  };
  const undoLabel = uSide ? labels[uSide][0] : null;
  const redoLabel = rSide ? labels[rSide][1] : null;
  // stable: the panels re-render for a change of step, not for a frame of playback
  const history = useMemo(() => ({ undoLabel, redoLabel, undo: () => histFns.current.undo(), redo: () => histFns.current.redo() }), [undoLabel, redoLabel]);
  // a fresh change in one hook ends the other's redo line (one history, one redo line)
  const seenMax = useRef(0);
  const { undoAt: mUndo, redoAt: mRedo } = map.edits;
  const { undoAt: eUndo, redoAt: eRedo, clearRedo: clearEditRedo } = setEdit;
  const ceUndo = ceUndoTop?.undoAt ?? null;
  const ceRedo = ceRedoTop?.redoAt ?? null;
  const clearClipEditRedo = clipEdit.clearRedo;
  const fUndo = clipOpen ? framing.undoAt : null;
  const fRedo = clipOpen ? framing.redoAt : null;
  const clearFramingRedo = framing.clearRedo;
  const clearMapRedo = map.edits.clearRedo;
  const { undoAt: cUndo, redoAt: cRedo, clearRedo: clearClipsRedo } = clipsHook;
  const { undoAt: xUndo, redoAt: xRedo } = exportHook.tops;
  const clearExportRedo = exportHook.clearRedo;
  const { undoAt: sUndo, redoAt: sRedo, clearRedo: clearSettingsRedo } = settings;
  useEffect(() => {
    const f = freshChange(
      { mapUndo: mUndo, mapRedo: mRedo, editUndo: eUndo, editRedo: eRedo, clipsUndo: cUndo, clipsRedo: cRedo, exportUndo: xUndo, exportRedo: xRedo, clipEditUndo: ceUndo, clipEditRedo: ceRedo, framingUndo: fUndo, framingRedo: fRedo, settingsUndo: sUndo, settingsRedo: sRedo },
      seenMax.current,
    );
    seenMax.current = f.seenMax;
    if (f.clearEditRedo) clearEditRedo();
    if (f.clearMapRedo) clearMapRedo();
    if (f.clearClipsRedo) clearClipsRedo();
    if (f.clearExportRedo) clearExportRedo();
    if (f.clearClipEditRedo) clearClipEditRedo();
    if (f.clearFramingRedo) clearFramingRedo();
    if (f.clearSettingsRedo) clearSettingsRedo();
  }, [mUndo, mRedo, eUndo, eRedo, cUndo, cRedo, xUndo, xRedo, ceUndo, ceRedo, fUndo, fRedo, sUndo, sRedo, clearEditRedo, clearMapRedo, clearClipsRedo, clearExportRedo, clearClipEditRedo, clearFramingRedo, clearSettingsRedo]);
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
  // the Cuts row's edges: a drag (either edge) or ⌥← ⌥→ (the end edge, one beat); the engine snaps, locks and may refuse
  const { moveEdge } = actions;
  const opState = useRef({ blocked: actions.blocked, busy: actions.busy });
  opState.current = { blocked: actions.blocked, busy: actions.busy };
  const onCutEdge = useCallback(
    (edge: "start" | "end", from: number, to: number) => {
      // blocked: moveEdge only says why; nothing will answer, so nothing is held or followed
      if (!opState.current.blocked) {
        followEdge.current = edge === "start" ? "end" : "start";
        edgeOut.current = { of: edgesOfNow.current, edge, from, to, want: to };
        holdEdge({ edge, from, to });
      }
      moveEdge(from, to);
    },
    [moveEdge, holdEdge],
  );
  sendEdge.current = onCutEdge;
  sendNext.current = () => {
    for (let n = edgeNext.current.shift(); n; n = edgeNext.current.shift()) {
      const at = shotAt(shotsNow.current, n.in);
      const cut = at && shotSelection(at, shotsNow.current);
      if (cut && Math.abs(cut[n.edge] - n.to) > 1e-6) return onCutEdge(n.edge, cut[n.edge], n.to);
    }
  };
  /** An edge let go at `to`: saved now, or after the change of the cuts that is on its way (never refused). `from`: where the cuts have it. */
  const { opOut } = actions;
  const dropCutEdge = useCallback(
    (edge: "start" | "end", from: number, to: number) => {
      const held = { edge, from, to };
      const out = edgeOut.current;
      if (opState.current.blocked || !(out || opOut())) return onCutEdge(edge, from, to);
      if (out && sameEdge(out, held)) out.want = to;
      else {
        // just past its start: a length, a split or a merge leaves that where it is, and a start on its way may be refused
        const at = shotAt(shotsNow.current, edge === "end" ? from - 1e-6 : from + 1e-6);
        const start = (at && shotSelection(at, shotsNow.current)?.start) ?? from;
        edgeNext.current = [...edgeNext.current.filter((x) => !sameEdge(x, held)), { ...held, in: (edge === "end" ? Math.max(start, drawnEdge(heldNow.current, "start", start)) : start) + 1e-6 }];
      }
      holdEdge(held);
    },
    [onCutEdge, opOut, holdEdge],
  );
  /** the selected cut's edge one beat on: from where the steps before it put it, while the first of them saves */
  const stepCutEdge = useCallback(
    (edge: "start" | "end", dir: 1 | -1) => {
      const all = shotsNow.current;
      const cut = editSelNow.current;
      if (cut?.kind !== "shot" || !mapData || opState.current.busy === "Updating…") return; // every cut is about to change
      const before = shotAt(all, cut.start - 1e-6);
      const after = shotAt(all, cut.end + 1e-6);
      if (edge === "end" && (!after || after.start < cut.end - 1e-6)) return void (dir === 1 && speak("That's the last cut."));
      const [lo, hi] = edge === "start" ? [before?.start ?? cut.start, cut.end] : [cut.start, after!.end];
      const to = stepEdge(mapData.grid, drawnEdge(heldNow.current, edge, cut[edge]), dir, lo, hi);
      if (to === null) return speak((dir === 1) === (edge === "end") ? `The ${edge === "end" ? "next cut" : "cut before"} would be shorter than 2 beats.` : "A cut is at least 2 beats.");
      dropCutEdge(edge, cut[edge], to);
    },
    [mapData, dropCutEdge, speak],
  );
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
  const editKeys = {
    putCamera,
    onColour, pickCamera: colourStage.pickCamera, hasEdit, shots, editSel, selectShots, toggleView, toggleFx, addClipKey, toggleTab, panelOn: master !== "unset" && lanes.length > 0,
    history, actions, target, cameras: project.cameras, playFrom: map.playFrom, speak, stepCutEdge: cutsHere && hasEdit ? stepCutEdge : null,
    clipOpen, moveClip: clipStep.move, backToClips: () => navigate(`/p/${project.id}/clips`), togglePhone: () => setPhoneGuide((on) => !on),
    toggleSidePanels: ws.toggleSide, galleryOn, addClip: () => mapData && !readOnly && setAddingClip(true), clockFrom,
  };
  /** the Drops panel's keys (Y, N, D on Maybe and Missed one?): set while it is shown, asked before the song map's */
  const dropsKey = useRef<((e: KeyboardEvent) => boolean) | null>(null);
  const mapSelected = !!map.selection;
  const keys = useRef({ toggle, play, pause, seekTo, zoomAtPlayhead, fit, edges, maximised, mapKey: map.onKey, setSelection, preview, mapSelected, ...editKeys });
  keys.current = { toggle, play, pause, seekTo, zoomAtPlayhead, fit, edges, maximised, mapKey: map.onKey, setSelection, preview, mapSelected, ...editKeys };
  useEffect(() => {
    let swallowSpaceUp = false;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (topLayerOpen()) return;
        if (keys.current.preview.playing) keys.current.preview.stop();
        else if (keys.current.maximised) setMaximised(null);
        // an open menu or popover took this Esc on the layer stack and it never gets here; the
        // .popover check is for the drag readout (Esc cancels the drag); a field reverts first. A picked
        // song's bar is a .popover too, but it is part of the selection this clears
        else if (!document.querySelector(".popover:not(.song-bar), .menu") && !isTyping(e.target)) {
          const k = keys.current;
          // with a clip open and nothing selected, Esc goes back to the list
          if (k.clipOpen && !k.editSel && !k.mapSelected) return k.backToClips();
          k.setSelection(null);
          k.selectShots(null);
        }
        return;
      }
      // nothing acts behind an open menu, popover, dialog or tour: a menu keeps arrows, Enter and
      // letters to itself, but ⌘Z, ⌫, ⌥ arrows and Space would otherwise act behind it
      if (topLayerOpen() || controlKeeps(e)) return;
      const k = keys.current;
      // ⌘Z / ⇧⌘Z: one history, the song map's and the edit's, newest first
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.code === "KeyZ") {
        if (!(e.shiftKey ? k.history.redoLabel : k.history.undoLabel)) return;
        e.preventDefault();
        return e.shiftKey ? k.history.redo() : k.history.undo();
      }
      // the Clips page has no timeline: only its own two keys act there (a card has its own, ClipsGallery)
      if (k.galleryOn) {
        if (e.code !== "KeyC" || e.metaKey || e.ctrlKey || e.altKey) return;
        e.preventDefault();
        if (!e.repeat) (e.shiftKey ? k.toggleTab : k.addClip)();
        return;
      }
      if (dropsKey.current?.(e)) return;
      // [ ] with a clip open: its start and end handle, one beat (⇧ one bar), before the song map's previous / next drop
      if (k.clipOpen && !e.altKey && !e.metaKey && !e.ctrlKey && (e.code === "BracketLeft" || e.code === "BracketRight")) {
        e.preventDefault();
        if (e.repeat) return; // one step per press: a held key would make an undo step per repeat
        const n = e.shiftKey ? 4 : 1;
        void (e.code === "BracketLeft" ? k.moveClip("start", -n) : k.moveClip("end", n));
        return;
      }
      // B on Colour is Before (lib/useColourStage), never the song map's
      if (k.onColour && e.code === "KeyB" && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) return;
      // song map keys first: ⇧N, ⇧B, ⌥ arrows and ⌘Z come before the modifier returns below.
      // With a clip open none of them act: the songs and drops are the full set's, and aren't on that screen
      if (!k.clipOpen && k.mapKey(e)) return;
      // ⌥← ⌥→ (Cuts, a cut selected): move its end edge one beat
      if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight") && k.stepCutEdge && k.editSel?.kind === "shot") {
        e.preventDefault();
        if (!e.repeat) k.stepCutEdge("end", e.key === "ArrowRight" ? 1 : -1);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // F with a clip open: Show phone buttons
      if (k.clipOpen && e.code === "KeyF" && !e.shiftKey) {
        e.preventDefault();
        if (!e.repeat) k.togglePhone();
        return;
      }
      const now = playhead.get();
      const fr = live.current.frame;
      const act = (fn: () => void) => {
        e.preventDefault();
        fn();
      };
      if (k.onColour) {
        // Colour: a number is the camera to grade, the cuts are only gone to; the cuts' own keys do nothing here
        if (!e.shiftKey && /^Digit[1-9]$/.test(e.code)) {
          const cam = k.cameras[Number(e.code.slice(5)) - 1];
          return act(() => (cam ? k.pickCamera(cam.id) : k.speak(`There is no camera ${e.code.slice(5)}.`)));
        }
        if (!e.shiftKey && (e.code === "Comma" || e.code === "Period") && k.hasEdit) {
          const to = cutTarget(k.shots, now, e.code === "Period" ? 1 : -1);
          return act(() => to && k.seekTo(to.start));
        }
        if (["KeyP", "KeyA", "Comma", "Period"].includes(e.code) || (e.shiftKey && ["KeyE", "KeyL", "KeyR"].includes(e.code))) return;
      }
      // ⇧\ folds or opens the side panels (\ alone is Zoom to fit)
      if (e.code === "Backslash" && e.shiftKey) return act(() => !e.repeat && k.toggleSidePanels());
      if (k.hasEdit) {
        if (e.code === "KeyP" && !e.shiftKey) return act(() => !e.repeat && k.toggleView());
        if (e.code === "KeyE" && e.shiftKey) return act(() => !e.repeat && k.toggleFx());
        if (e.code === "KeyL" && e.shiftKey) {
          const r = k.target ?? shotAt(k.shots, now);
          return act(() => {
            if (e.repeat) return;
            if (r) k.actions.toggleLockKey({ start: r.start, end: r.end });
            else k.speak("No cut at the playhead.");
          });
        }
        if (e.code === "KeyR" && e.shiftKey)
          return act(() => {
            if (e.repeat) return;
            if (!k.target) return k.speak(NO_SELECTION_SAY);
            const picks = shotsIn(k.shots, k.target);
            if (picks.length > 0 && picks.every((s) => s.locked)) return k.speak("Every cut is locked. Unlock some to re-cut.");
            k.actions.rerollRange(k.target);
          });
        // one save and one undo step a press
        if (!e.shiftKey && /^Digit[1-9]$/.test(e.code)) return act(() => !e.repeat && k.putCamera(Number(e.code.slice(5))));
        if (e.code === "KeyA" && !e.shiftKey && k.editSel) return act(() => k.playFrom(k.editSel!.start));
        if (e.code === "Comma" || e.code === "Period") {
          const dir = e.code === "Period" ? 1 : -1;
          if (e.shiftKey) return act(() => k.selectShots(extendBy(k.shots, k.editSel, now, dir)));
          const to = cutTarget(k.shots, now, dir);
          return act(() => {
            if (!to) return;
            k.selectShots(shotSelection(to, k.shots));
            k.seekTo(to.start);
          });
        }
      }
      if (e.code === "KeyC" && !e.shiftKey && k.panelOn && !k.clipOpen) return act(() => !e.repeat && k.addClipKey());
      if (e.code === "KeyC" && e.shiftKey && k.panelOn) return act(() => !e.repeat && k.toggleTab());
      // e.code first for the punctuation keys: their e.key varies with the keyboard layout
      const key = e.code === "Backslash" ? "\\" : e.code === "Equal" ? "=" : e.code === "Minus" ? "-" : e.key;
      switch (key) {
        case " ":
          swallowSpaceUp = true; // a focused button would otherwise activate on keyup
          return act(() => !e.repeat && k.toggle());
        case "ArrowLeft":
          return act(() => k.seekTo(now - (e.shiftKey ? 5 : 1) * fr));
        case "ArrowRight":
          return act(() => k.seekTo(now + (e.shiftKey ? 5 : 1) * fr));
        case "ArrowUp":
        case "ArrowDown": {
          const to = nextEdge(k.edges, now, key === "ArrowDown" ? 1 : -1);
          return act(() => to !== null && k.seekTo(to));
        }
        case "Home":
          return act(() => k.seekTo(e.shiftKey ? 0 : live.current.extent.start));
        case "End":
          return act(() => k.seekTo(e.shiftKey ? live.current.masterDuration : live.current.extent.end));
        case "=":
        case "+":
          return act(() => k.zoomAtPlayhead(ZOOM_STEP));
        case "-":
        case "−":
          return act(() => k.zoomAtPlayhead(1 / ZOOM_STEP));
        case "\\":
          return act(k.fit);
      }
      if (e.shiftKey) return; // ⇧J is the jobs popover
      if (e.code === "KeyK")
        act(() => {
          stopPreview.current(); // whatever plays, K stops it: an intro or outro being checked too
          k.pause();
        });
      else if (e.code === "KeyL") act(k.play);
      else if (e.code === "KeyJ") act(() => k.seekTo(now - J_BACK_S));
      else if (e.code === "KeyT")
        act(() => {
          if (!e.repeat) speak(signedTimecode(now - k.clockFrom, fps));
        });
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === " " && swallowSpaceUp) {
        swallowSpaceUp = false;
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, [fps, speak, playhead]);

  // once the asked-for step shows: Show in clips focuses its row; ⇧C moves focus into the panel it shows
  // (the first clip, else the page; a panel's title; on Drops its selected tab)
  useEffect(() => {
    if (!pendingFocus || onClips !== pendingFocus.clips) return;
    setPendingFocus(null);
    if (pendingFocus.clip !== undefined) setClipFocus((f) => ({ id: pendingFocus.clip ?? null, token: f.token + 1 }));
    else if (onClips) setClipFocus((f) => ({ id: null, token: f.token + 1 }));
    else (document.querySelector<HTMLElement>(".tl-side-stack .side-title") ?? document.querySelector<HTMLElement>('.drops-panel [role="tab"][aria-selected="true"]'))?.focus();
  }, [pendingFocus, onClips]);
  // back from a clip: its card has the focus
  const wasOpen = useRef<string | null>(null);
  useEffect(() => {
    const was = wasOpen.current;
    wasOpen.current = clipOpen ? openClipId : null;
    if (was && galleryOn) setClipFocus((f) => ({ id: was, token: f.token + 1 }));
  }, [clipOpen, openClipId, galleryOn]);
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
            />
          )
        : undefined,
    [step, editView, project, readOnly, mapData, cuts.level, cuts.setLevel, actions, coverage, blocksByCamera, asker, playheadIn, now, fxOffNow, clipUi, defaults],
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
  const [shotMenu, setShotMenu] = useState<{ x: number; y: number; shot: Shot } | null>(null);
  const openShotMenu = useCallback(
    (shot: Shot, x: number, y: number) => {
      selectShots(shotSelection(shot, shotsNow.current));
      setShotMenu({ x, y, shot });
    },
    [selectShots],
  );
  /** the cut's camera, as picture tiles in a small popover at the pointer (never a pick-one submenu) */
  const [camPop, setCamPop] = useState<{ x: number; y: number; shot: Shot } | null>(null);
  const shotMenuItems = (m: NonNullable<typeof shotMenu>): MenuItem[] => {
    const s = m.shot;
    return [
      { label: s.locked ? "Unlock cut" : "Lock cut", edit: true, run: () => actions.toggleLock({ start: s.start, end: s.end }) },
      { label: "Try another", edit: true, disabled: s.locked, hint: "Unlock it to re-cut.", run: () => actions.rerollRange({ start: s.start, end: s.end }) },
      { label: "Camera…", edit: true, run: () => setCamPop({ x: m.x, y: m.y, shot: s }) },
      { label: "Play from 2 bars before", run: () => map.playFrom(s.start) },
    ];
  };
  const projectMixNow = useMemo(() => projectMix(project, editView), [project, editView]);
  const editSettings = editView?.settings;
  // a part's own Cut every and Cameras show on Drops; on Cuts and Motion a section is a level of the panel
  const partCuts = step === "drops";
  const { playFrom: mapPlayFrom, edit: mapEdit } = map;
  const songMaybe = useMemo<SongMaybeActions | null>(
    () =>
      mapData
        ? {
            play: (t: number) => mapPlayFrom(t),
            accept: (t: number) => mapEdit(edits.acceptSongMaybe(mapData, t)),
            dismiss: (t: number) => mapEdit(edits.dismissSongMaybe(mapData, t)),
          }
        : null,
    [mapData, mapPlayFrom, mapEdit],
  );
  const partExtras = useMemo(
    () =>
      (editView && editSettings) || mapData
        ? (part: EffectivePart) => (
            // keyed by the part: a pending change flushes into its own part, never the next one
            <Fragment key={part.start}>
              {editView && editSettings && (
                hasEdit && partCuts && <PartControls part={part} settings={editSettings} cams={projectMixNow.cams} projectMix={projectMixNow.values} shots={shots} actions={actions} projectId={project.id} />
              )}
              {mapData && <ClipAction spec={partSpec(mapData, part)} ui={clipUi} />}
            </Fragment>
          )
        : undefined,
    [editView, hasEdit, editSettings, projectMixNow, shots, actions, project.id, mapData, clipUi, partCuts],
  );
  // stable props: the EDIT lane re-renders for its own changes, not for every frame of the playhead
  const unsure = useMemo(() => mapData?.grid.unsure ?? NO_SPANS, [mapData]);
  const beatS = useMemo(() => (mapData?.grid ? beatPeriod(mapData.grid) : null), [mapData]);
  const dropLines = useMemo(() => <DropLines data={mapData} view={view} widthPx={widthPx} dim={ms.dim} />, [mapData, view, widthPx, ms.dim]);
  const editNote = editLaneNote(editView, edit.error);
  // the Cuts row: why each cut is there, and the selected cut's edges drag (not while the edit can't change)
  const cutWhy = useMemo(() => (cutsHere && mapData ? (sh: Shot) => whyText(sh, mapData) : undefined), [cutsHere, mapData]);
  const cutEdges = useMemo(
    () => (cutsHere && mapData && !actions.blocked ? { grid: mapData.grid, onMove: dropCutEdge, onStep: stepCutEdge, held: heldEdges, busy: actions.busy === "Updating…" } : null),
    [cutsHere, mapData, actions.blocked, dropCutEdge, stepCutEdge, heldEdges, actions.busy],
  );
  const showEditLane = master !== "unset" && lanes.length > 0 && (!!editView || !!edit.error);
  const editSlot = showEditLane
    ? {
        chips,
        onRetryMotion: motionFailed ? actions.retrySave : undefined,
        head: <EditLaneHead view={editView} error={motionFailed ? null : edit.error} errorKind={edit.errorKind} genFailed={!!actions.genFail} genShown={step === "cuts" && !clipOpen && !ws.layout.sideCollapsed} onRetryGenerate={actions.retryGenerate} saving={edit.saving} busy={actions.busy} blocked={actions.blocked} onRetry={() => void edit.refetch()} menu={editView?.edit ? <PanelMenu items={editMenu} readOnly={!!actions.blocked} reason={actions.blocked ?? ""} label="Cuts row actions" /> : undefined} />,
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
  // Show suggested drops / Show beat warnings (transport): what the Songs & sections row draws
  // off by default (parent spec §5.3): the Maybe list is where suggested drops are checked
  const [showSuggested, setShowSuggested] = useState(false);
  const [showWarnings, setShowWarnings] = useState(false);
  // the same count as the Drops panel's "Suggestions · {n} left" (audit U12: one source, lib/dropsWalk)
  const suggested = useMemo(() => (mapData ? openSuggestions(mapData).length : 0), [mapData]);
  // the room sound: its row under the music, and hearing it as the set plays (off until asked for)
  const room = shownRoom(project, exportHook.view);
  const roomSounds = useMemo(() => placedSounds(project, room), [project, room]);
  const [hearRoom, setHearRoom] = useState(false);
  const shows = { suggested, showSuggested, onSuggested: setShowSuggested, showWarnings, onWarnings: setShowWarnings };
  // the desktop app's menu bar: what's open and selected here, and the actions only this screen has
  const typing = () => {
    const a = document.activeElement as HTMLElement | null;
    return !!a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.isContentEditable);
  };
  useMenuState("timeline", {
    hasEdit,
    selection: editSel ? "cut" : (map.resolved?.kind ?? null),
    undoLabel: history.undoLabel,
    redoLabel: history.redoLabel,
    showSuggested,
    showWarnings,
    program: hasEdit && videoView === "program",
    effects: fxPreview.on,
  });
  useMenuHandler("edit.undo", () => (typing() ? void document.execCommand("undo") : history.undoLabel ? history.undo() : undefined));
  useMenuHandler("edit.redo", () => (typing() ? void document.execCommand("redo") : history.redoLabel ? history.redo() : undefined));
  useMenuHandler("view.suggested", () => setShowSuggested((v) => !v));
  useMenuHandler("view.warnings", () => setShowWarnings((v) => !v));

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
  // the side panel below shows its own accent (Re-run analysis, Make it a drop): the strip then has none
  // the shot inspector beside the timeline (not on Cuts or Motion: a cut is a level of the panel there)
  const shotSide = !!editSel && hasEdit && step !== "cuts" && step !== "motion" && !onColour;
  // off Drops the panel's Make it a drop is a plain button: only its Re-run analysis can be accent there
  // the step panel's own accent (Generate / Update edit on Cuts, Save as MP4 on Export) wins: the song map
  // panel's Re-run analysis then shows as a plain button, so a screen never has two
  const stepPanelShown = master !== "unset" && lanes.length > 0;
  const stepOwnsAmber = stepPanelShown && ((step === "cuts" && !!editView && (!editView.edit || editView.status === "stale")) || step === "export");
  const sideAmber =
    master !== "unset" && !shotSide && showSongMapSide && !stepOwnsAmber && sidePrimary(ms, map.analysisJob, onDrops ? map.resolved : null);
  const dropsFirst =
    (step === "cuts" || step === "motion") && progress && !progress.done
      ? `${plural(progress.found - progress.confirmed, "drop")} to check`
      : null;
  const goDrops = dropsFirst ? (
    <Link className="next-step-link" to={`/p/${project.id}/drops`}>
      {dropsFirst}
    </Link>
  ) : null;
  // the panel's own accent: Generate edit with no edit, Update edit on a stale one
  const panelAmber = !!editView && (!editView.edit || editView.status === "stale");
  const cutsNote =
    step === "cuts" && master !== "unset" && lanes.length > 0 && editView ? (
      <>
        <StepNote
          status={!editView.edit ? (actions.generating ? "Making your cut…" : "No cuts yet") : "Your cut is ready"}
          links={
            (goDrops || (editView.waiting_sync ?? 0) > 0) && (
              <>
                {/* unchecked drops are a quiet link: the cut is already made, checking them only sharpens it */}
                {goDrops}
                <WaitingSync projectId={project.id} n={editView.waiting_sync ?? 0} />
              </>
            )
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
          (goDrops || panelAmber) && (
            <>
              {goDrops}
              {panelAmber && (
                <Link className="next-step-link" to={`/p/${project.id}/cuts`}>
                  {editView?.edit ? "Update on Cuts" : "Go to Cuts"}
                </Link>
              )}
            </>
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
      failDetail={clipStep.failed ? (clipEdit.error?.detail || null) : null}
      onRetry={clipStep.retry}
      level={cuts.level}
      data={mapData ?? null}
      framing={
        vertical.target && !vertical.whole && (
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
  // ---- the Export step: the panel has the one accent (Save as MP4); the strip says what to do, plainly ----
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
  const exportPanel = exportOn || (onExport && soundOnly && exportView?.blocked_reason === "no_synced_camera") ? (
    <ExportPanel project={project} exp={exportHook} now={now} onJump={seekTo} onPlay={playFades} playing={preview.playing} setPlays={playing} onHear={hearAlone} soundVersion={exportVersion} onRenameSong={renameSong} renameOff={renameOff} music={exportMusic} />
  ) : null;
  const lights = colour.view?.grade?.lights;
  const lightRow =
    onColour && lights && lights.length > 1
      ? { head: <LightLaneHead />, lane: <LightLane lights={lights} view={view} widthPx={widthPx} end={setShots.at(-1)?.end ?? musicSpan?.end ?? masterDuration} disabled={readOnly || colour.auto !== null || colour.busy} onMove={moveLight} onEdgeDrag={onEdgeDrag} /> }
      : null;
  const colourPanel = onColour && master !== "unset" && lanes.length > 0 ? (
    <ColourPanel project={project} colour={colour} exp={exportHook} stage={colourStage} cameras={stageCameras} playhead={playhead} seekTo={seekTo} shots={setShots} data={mapData ?? null} blocked={readOnly ? ENGINE_DOWN : null} />
  ) : null;
  const exportLimits = exportView?.status === "ready" ? exportView.limits : null;
  const exportHandles =
    exportOn && exportPlan && exportLimits ? <ExportHandles view={view} widthPx={widthPx} plan={exportPlan} limits={exportLimits} onChange={moveHandle} onReveal={revealHandle} /> : undefined;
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
  /** the View menu: what the rows and the picture show, how tall the lanes are, how the screen is laid out */
  const viewMenu = (
    <>
      <ShowSwitches t={shows} />
      {room && <Switch label="Hear the room" title={`${room.label}, under the music`} checked={hearRoom} disabled={!roomSounds.length} onChange={() => setHearRoom(!hearRoom)} />}
      {clipOpen && <Switch label="Phone buttons" title="Phone buttons (F)" checked={phoneGuide} onChange={() => setPhoneGuide(!phoneGuide)} />}
      {exportOn && exportPlan && (
        <div className="view-row">
          <Button size="sm" onClick={() => showFades("intro")}>
            Show the start
          </Button>
          <Button size="sm" onClick={() => showFades("outro")}>
            Show the end
          </Button>
        </div>
      )}
      <ResetRows onReset={laneSizes.resetRows} />
      {lanes.length > 0 && <LayoutChoices ws={ws} />}
    </>
  );
  const exportBlock = exportView && exportView.status === "blocked" ? blockedText(exportView.blocked_reason) : null;
  const exportedKind = latestExport(exportView);
  /** exported once, but something in it (a cut, the sync, a setting) is newer than every file made */
  const exportedBefore = !exportedKind && !!(exportView?.last_video || exportView?.last_export || exportView?.last_editor);
  const exportedAs = exportedKind && EXPORTED_AS[exportedKind];
  // blocked, the panel itself says why and where to go
  const exportNote =
    exportOn && !exportBlock ? (
      <StepNote
        status={exportedAs ?? (exportedBefore ? "Changed since your last export" : "Set the start, end and room sound, then save")}
        detail={exportedAs ? "Change anything and save it again." : exportedBefore ? "Save it again to include the changes." : "The picture fades up from black and the room sound rises, then hands over to your music."}
      />
    ) : null;
  // ---- the way forward: one button at the app bar's right, on every step but the last. White unless the panel
  // holds something more pressing (Make cuts, Update cuts, Re-run analysis); on Export saving the video is the way forward ----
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
    <NextStepButton name="Export" primary={!sideAmber && !autoWaits && !soundOnly} disabled={!soundOnly && (!editView?.edit || !!noFootage)} reason={noFootage ?? noCuts} onClick={go("export")} />
  ) : onExport ? (
    <NextStepButton name="Clips" disabled={!!exportBlock || !!noFootage} reason={noFootage ?? exportBlock?.title} onClick={go("clips")} />
  ) : null;
  // the panel beside the video: on Drops the video stands alone (one accent per state)
  const topPanel = onDrops ? null : onClips ? clipPanel : onExport ? exportPanel : onColour ? colourPanel : editPanel;
  const panelNote = onClips ? clipNote : onExport ? exportNote : step === "motion" ? motionNote : cutsNote;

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
        <LookPreview project={project} shots={shots} drops={foundDrops} playhead={playhead} end={masterDuration} playing={playing} onPause={pause} music={master === "ok"} motion={fxPreview.on} />
      ) : null,
    [onColour, stageAir, stageCameras, colourStage, onDrops, mapData, playing, masterBuffering, playhead, clipOpen, vMonitorAt, fxPreview.on, airShot, phoneGuide, vTarget, vertical.xAfterDrag, vertical.preview, vertical.setX, vertical.picking, pickDj, setPicking, clipActions.blocked, vertical.whole, lookStage, project, shots, foundDrops, masterDuration, pause, master],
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
    laneSizes.fit(rowsShown(laneSizes.sizes, ids, !!editSlot, !!editSlot?.motion, !clipOpen, !!room), el.clientHeight - RULER_PX - (cameraGroup(ids) ? FOLDED_PX : 0));
  };

  // ---- the workspace: which panels show where, folded or not, on which side ----
  const L = ws.layout;
  const onLeft = L.side === "left";
  const topName = onClips ? "Clip" : onExport ? "Export" : onColour ? "Color" : step === "motion" ? "Motion" : "Cuts";
  // no cameras: the steps that need one say so where their panel would be (Drops works from the music alone)
  const wantsCamera = lanes.length === 0 && master !== "unset" && !onDrops;
  // Export's own panel says it once there is sound to save
  const stepPanel = wantsCamera && !(onExport && exportPanel) ? (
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
          cameraUse={cameraUse}
          musicSpan={musicSpan}
          onBackground={step === "cuts" || step === "motion" || clipOpen ? onBackground : undefined}
          clockFrom={clockFrom}
          songRows={!clipOpen}
          rulerLabels={exportHandles && exportPlan ? [{ t: exportPlan.musicStart, text: "Music starts" }, { t: exportPlan.musicEnd, text: "Music ends", before: true }] : undefined}
          overlay={clipHandles ?? exportHandles}
          songMap={{
            head: (
              <SongMapHead
                state={ms}
                onRerun={map.rerunFromDialog}
                rerunBlocked={ms.rerunBlocked}
                saveState={mapUi.saveNote}
                menuItems={mapUi.headMenu.items}
                onMenuOpen={mapUi.headMenu.onOpen}
                onCheckNext={map.checkNext}
                countShown={!onDrops}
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
      : shotSide && editSel && editView
        ? { name: "Cut", el: (<ShotInspector shots={shots} selection={editSel} project={project} blocks={blocksByCamera} beatPeriod={beatS} actions={actions} onPlayFrom={map.playFrom} fxOff={!fxPreview.on} clip={clipUi} onClose={closeCut} />) }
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
  // the side column (audit U14): the step's panel, stacked over the song map's or the cut's when one shows, runs the
  // window's height beside the picture and the timeline (never a box squeezed in beside the picture)
  const sideStack = [...(topShown ? [{ name: topName, el: <PanelNote.Provider value={wantsCamera ? null : panelNote}>{stepPanel}</PanelNote.Provider> }] : []), ...(bottom ? [bottom] : [])];
  const bodySide = sideStack.length > 0;
  const stackName = sideStack.map((x) => x.name).join(" · ");
  // a dot on a folded panel's rail when something new opened in it meanwhile
  const foldedAs = useRef<string | null>(null);
  useEffect(() => {
    foldedAs.current = L.sideCollapsed ? stackName : null;
    // only when it folds: what it showed then is what "new" is measured against
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [L.sideCollapsed]);
  const attention = L.sideCollapsed && foldedAs.current !== null && stackName !== "" && stackName !== foldedAs.current;
  const screenRef = useRef<HTMLDivElement>(null);
  const workRef = useRef<HTMLDivElement>(null);
  const sideDivider = (key: string) => (
    <Divider
      key={key}
      orientation="vertical"
      label="Panel width"
      value={L.sideW}
      min={SIDE_W.min}
      max={SIDE_W.max}
      sign={onLeft ? 1 : -1}
      onChange={ws.setSideW}
      onDrag={(w) => screenRef.current?.style.setProperty("--side-w", `${w}px`)}
      onCancel={() => screenRef.current?.style.setProperty("--side-w", `${L.sideW}px`)}
      measure={() => {
        const work = workRef.current;
        const slot = work?.querySelector<HTMLElement>(":scope > .ws-side-slot");
        // not laid out (a test, a hidden window): the stored width and its own limits stand
        return work && slot && slot.offsetWidth > 0 ? { value: slot.offsetWidth, max: Math.min(SIDE_W.max, work.clientWidth - MAIN_MIN_W) } : null;
      }}
      onReset={() => ws.setSideW(SIDE_W.def)}
    />
  );
  /** the main column's parts, then the divider and the panel (or its rail): the grid's areas place them */
  // every part carries its own key: the timeline and the picture never remount when a panel comes, goes or moves
  const cells = (main: ReactNode, name: string, panel: ReactNode, dividerKey: string): ReactNode[] => {
    const nodes = L.sideCollapsed
      ? [main, <SideRail key={`${dividerKey}-rail`} name={name} side={L.side} attention={attention} onOpen={() => ws.setSideCollapsed(false)} />]
      : [
          main,
          sideDivider(dividerKey),
          <SideSlot key={`${dividerKey}-slot`} name={name} side={L.side} width={L.sideW} onCollapse={() => ws.setSideCollapsed(true)} onMove={ws.setSide} screenRef={workRef}>
            {panel}
          </SideSlot>,
        ];
    // on the left the panel also comes first in the page, so Tab reaches things in the order they are seen
    return onLeft ? nodes.reverse() : nodes;
  };
  const videoBox = useRef<HTMLDivElement>(null);
  const screenStyle = { "--side-w": `${L.sideW}px` } as React.CSSProperties;
  const hasPicture = lanes.length > 0;
  const rowsFor = (h: number | null) => workRows(h, hasPicture && !L.videoCollapsed);


  // the main column: the picture, the transport and the timeline; keyed, so a panel coming, going or moving never remounts it
  const videoEl = (
    <div ref={videoBox} className={L.videoCollapsed ? "ws-video ws-hidden" : "ws-video"} key="video">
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
        <div className="ws-hrow">
          <Divider
            orientation="horizontal"
            label="Video height"
            value={L.videoH ?? VIDEO_H.min}
            min={VIDEO_H.min}
            max={videoMax()}
            onChange={ws.setVideoH}
            onDrag={(h) => {
              const work = workRef.current;
              if (!work) return;
              // the picture's height is the user's from the first pixel: the timeline's default cap goes
              delete work.dataset.auto;
              work.style.setProperty("grid-template-rows", rowsFor(h));
            }}
            onCancel={() => {
              const work = workRef.current;
              if (!work) return;
              if (L.videoH === null) work.dataset.auto = "";
              work.style.setProperty("grid-template-rows", rowsFor(L.videoH));
            }}
            measure={() => {
              const pic = videoBox.current?.parentElement;
              const tl = workRef.current?.querySelector<HTMLElement>(".ws-tl");
              return pic && tl && pic.offsetHeight > 0 ? { value: pic.offsetHeight, max: pic.offsetHeight + tl.offsetHeight - TIMELINE_MIN_H } : null;
            }}
            onReset={() => ws.setVideoH(null)}
          />
          <button type="button" className="ws-collapse ws-collapse-video" aria-expanded={true} aria-label="Collapse video" title="Collapse video" onClick={() => ws.setVideoCollapsed(true)}>
            <Icon name="chevronUp" size={14} />
          </button>
        </div>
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
        history={history}
        menu={viewMenu}
      />
      </div>
      <div className="ws-tl">{timelineEl}</div>
      <div className="ws-extras">
      {mapUi.dialog}
      <UnlockDialog actions={actions} />
      {shotMenu && (
        <ContextMenu x={shotMenu.x} y={shotMenu.y} label="Cut actions" items={shotMenuItems(shotMenu)} readOnly={!!actions.blocked} reason={actions.blocked ?? ""} onClose={() => setShotMenu(null)} />
      )}
      {camPop && (
        <CutCameraPopover
          x={camPop.x}
          y={camPop.y}
          shot={camPop.shot}
          project={project}
          blocks={blocksByCamera}
          blocked={actions.blocked}
          onPick={(id) => actions.setCamera(camPop.shot, id)}
          onClose={() => setCamPop(null)}
        />
      )}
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
    <SettingStepsContext.Provider value={settingSteps}>
    <EdgeDragContext.Provider value={onEdgeDrag}>
    <div ref={screenRef} className="tl-screen" data-page={galleryOn ? "clips" : clipOpen ? "clip" : undefined} data-span={exportHandles || clipOpen ? "" : undefined} style={screenStyle} data-side={L.side} data-panels={L.sideCollapsed ? "folded" : "open"} data-video={L.videoCollapsed ? "folded" : "open"}>
      <h1 className="sr-only">{galleryOn ? "Clips" : clipOpen ? "Clip" : "Timeline"}</h1>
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
        <StepTour key={step} step={step} ready={onClips ? clipOpen && !!clipHandles && !!vertical.target && !!clipView?.edit : onExport ? !!exportPanel && exportView?.status === "ready" : hasEdit} />
      )}

      {master === "unset" && lanes.length > 0 && (
        <div className="notice stack-gap" role="status">
          <span className="grow">Add the music on Import. Everything lines up to it.</span>
          <Link to={`/p/${project.id}/import`}>Go to Import</Link>
        </div>
      )}
      {clipGone && (
        <div className="panel panel-body stack-gap tl-empty" role="status">
          <EmptyState
            icon="clips"
            title="Clip not found"
            hint="It may have been deleted."
            action={
              <Link className="btn primary" to={`/p/${project.id}/clips`}>
                Back to clips
              </Link>
            }
          />
        </div>
      )}
      {lanes.length === 0 && !wantsCamera && (
        // an empty project's later steps (audit U20): one clear way back to Import, never an empty timeline
        <div className="panel panel-body stack-gap tl-empty" role="status">
          <EmptyState
            icon="footage"
            title={master === "unset" ? "Nothing imported yet" : "No footage yet"}
            hint={master === "unset" ? "Add the music and your cameras on Import." : "Add your cameras on Import. The music is already in."}
            action={
              <Link className={master === "unset" ? "btn primary" : "btn"} to={`/p/${project.id}/import`}>
                Go to Import
              </Link>
            }
          />
        </div>
      )}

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
        />
      )}
      {clipOpen && !clipGone && lanes.length > 0 && master !== "unset" && <ClipHead projectId={project.id} clip={clipNow} hook={clipsHook} blocked={clipUi.blocked} say={speak} onOpen={openClip} />}
      {!galleryOn && !clipGone && (lanes.length > 0 || master !== "unset") && (
        <div ref={workRef} className={bodySide ? "tl-work" : "tl-work solo"} style={workStyle} data-side={L.side} data-panel={panelState} data-auto={hasPicture && !L.videoCollapsed && L.videoH === null ? "" : undefined}>
          {workNodes}
        </div>
      )}
    </div>
    </EdgeDragContext.Provider>
    </SettingStepsContext.Provider>
    </ColourClockContext.Provider>
    </LiveColourContext.Provider>
  );
}

// ---- the parts that read the playhead (audit U1): each renders per playhead move, the screen does not ----

type GridProps = React.ComponentProps<typeof VideoGrid>;

/**
 * The picture: works out which recording each camera shows and, in Program mode, the camera on air, from the
 * playhead; re-renders only when one of those changes (or, while the Export step fades it, per frame).
 */
const ProgramPicture = memo(function ProgramPicture({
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
function DropCountdown({ playhead, data }: { playhead: PlayheadStore; data: AnalysisData }) {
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
function ClipWindow({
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

/** The Drops panel with "Mark drop · {time}" at the downbeat under the playhead (re-rendered once a bar). */
const DropsPanelHere = memo(function DropsPanelHere({ playhead, grid, ...rest }: Omit<React.ComponentProps<typeof DropsPanel>, "hereT"> & { playhead: PlayheadStore; grid: Grid | null }) {
  const select = useCallback((t: number) => (grid ? (snapDownbeat(grid, t)?.t ?? null) : null), [grid]);
  const hereT = usePlayheadSelect(playhead, select);
  return <DropsPanel {...rest} hereT={hereT} />;
});

/** The song map's panel: the one place on this screen that reads the jobs' live progress (the analysis' time left). */
function SongMapSide(props: Omit<React.ComponentProps<typeof TimelineSide>, "etaMin">) {
  const jobs = useProjectJobs();
  const stats = useJobStats(jobs);
  const etaMin = props.job ? (stats.jobEta[props.job.id] ?? null) : null;
  return <TimelineSide {...props} etaMin={etaMin} />;
}

/** The transport with the playhead's timecode: renders per frame, so it stays small. */
function TransportLive({ playhead, from, ...rest }: Omit<React.ComponentProps<typeof Transport>, "t"> & { playhead: PlayheadStore; /** what reads 0:00 */ from: number }) {
  const t = usePlayhead(playhead);
  return <Transport {...rest} t={t - from} />;
}

/** The right-click "Camera…": the cut's camera as picture tiles in a small popover at the pointer. Esc, a click outside or a pick closes it. */
function CutCameraPopover({
  x,
  y,
  shot,
  project,
  blocks,
  blocked,
  onPick,
  onClose,
}: {
  x: number;
  y: number;
  shot: Shot;
  project: React.ComponentProps<typeof CutCameraTiles>["project"];
  blocks: React.ComponentProps<typeof CutCameraTiles>["blocks"];
  blocked: string | null;
  onPick: (cameraId: string) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [before] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null));
  const close = useRef(() => {});
  close.current = () => {
    onClose();
    before?.focus();
  };
  useLayer(true, () => close.current());
  const [pos, setPos] = useState({ x, y });
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (r) setPos({ x: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)), y: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) });
  }, [x, y]);
  useEffect(() => {
    const root = ref.current;
    (root?.querySelector<HTMLButtonElement>('[aria-pressed="true"]') ?? root?.querySelector<HTMLButtonElement>("button:not(:disabled)"))?.focus();
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close.current();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);
  return (
    <div
      ref={ref}
      className="popover cut-camera-pop"
      role="dialog"
      aria-label="Choose the camera"
      style={{ left: `${pos.x}px`, top: `${pos.y}px` }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <CutCameraTiles
        project={project}
        shot={shot}
        blocks={blocks}
        label="Camera for this shot"
        disabled={!!blocked}
        onPick={(id) => {
          onPick(id);
          close.current();
        }}
      />
      {blocked && <p className="muted field-hint">{blocked}</p>}
    </div>
  );
}
