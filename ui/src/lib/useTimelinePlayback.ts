/**
 * The timeline's playback: the clock over the music, the cameras' videos following it, the playhead, the visible part of
 * the timeline (zoom, pan, follow), seeking, scrubbing and an edge being dragged. An open clip is read here too, since
 * the timeline then covers only that clip.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PlayheadStore } from "./playhead";
import { clipMasterGain, loopTime, type ClipTimes } from "./clipPlayback";
import type { MasterState } from "../components/Timeline";
import { autoHeadW, nameFloors } from "../components/Lane";
import { useLaneSizes } from "./laneSizes";
import type { VideoEvents } from "../components/VideoGrid";
import { MasterClock } from "./clock";
import { useClips } from "./useClips";
import { clipBounds } from "./clipHandles";
import { useEdit } from "./useEdit";
import { useProgramFx } from "./useProgramEffects";
import { PlaybackController, type Follower, type FollowerVideo } from "./playback";
import { useOpenClipId, type TimelineStep } from "./timelineStep";
import { zero } from "./setClock";
import { clampView, followView, minSpan, panBy, zoomAt, type LaneInfo, type View } from "./timeline";
import { musicOfflineText } from "./missing";
import { audioAdapter, mediaAdapter, release } from "./mediaAdapters";
import type { Fps, Project } from "../api/types";

interface Inputs {
  project: Project;
  step: TimelineStep;
  lanes: LaneInfo[];
  extent: View;
  master: MasterState;
  masterDuration: number;
  /** the project's drive is gone: nothing plays */
  offline: boolean;
  fps: Fps;
  /** one frame, in seconds */
  frame: number;
  /** the recordings that play at a time, null: all of them. Read while playing, never during a render. */
  focus: (t: number) => ReadonlySet<string> | null;
}

export type TimelinePlayback = ReturnType<typeof useTimelinePlayback>;

export function useTimelinePlayback({ project, step, lanes, extent, master, masterDuration, offline, fps, frame, focus }: Inputs) {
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
  const clockFrom = Math.round((openStart ?? zero()) / frame) * frame;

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
  /** the pictures along with a drag (the clock is already there); a seek ends it */
  const scrubPictures = useMemo(
    () => ({
      to: (x: number) => {
        controller.setFocus(focus(x));
        controller.scrub(x);
      },
      cancel: () => controller.endScrub(),
    }),
    // focus only reads the screen's ref: the first one stays right
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [controller],
  );
  useEffect(() => () => scrubPictures.cancel(), [scrubPictures]);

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
    controller.setFocus(focus(clock.currentTime));
    controller.tick();
    const now = clock.currentTime;
    applyT(now);
    if (live.current.following) {
      const next = followView(live.current.view, now, live.current.extent);
      if (next) applyView(next);
    }
    raf.current = requestAnimationFrame(onFrame);
    // focus only reads the screen's ref: the first one stays right
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
        clock.dragTo(x);
        applyT(clock.currentTime);
        scrubPictures.to(clock.currentTime);
      } else {
        scrubPictures.cancel();
        seekTo(x);
        if (resumeAfterScrub.current) play();
        resumeAfterScrub.current = false;
      }
    },
    [seekTo, clock, applyT, scrubPictures, pause, play],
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
        scrubPictures.cancel();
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
      clock.dragTo(x);
      applyT(clock.currentTime);
      scrubPictures.to(clock.currentTime);
    },
    [seekTo, clock, applyT, scrubPictures, pause, play, playhead],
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

  return {
    clock, playhead, playing, playBlocked, loadError, playError, masterBuffering, spoken, speak, pausedText, audioRef, events, fx,
    clipOpen, openClipId, setEdit, clipEdit, clipsHook, clipGone, openStart, openEnd, range, clockFrom, clipPlay, phoneGuide, setPhoneGuide,
    widthPx, setWidthPx, view, minS, live, following, applyView, setFollow, zoomAround, zoomAtPlayhead, pan, fit, followNow,
    applyT, setGain, stopPreview, seekTo, scrubPictures, play, pause, toggle, onScrub, dragGuide, laneSizes, onEdgeDrag, retryLoad,
  };
}
