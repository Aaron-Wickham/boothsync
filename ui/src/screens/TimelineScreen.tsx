import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import { DropLines, SongMapHead, SongMapStrip, type SelectFn } from "../components/SongMap";
import Timeline, { type MasterState } from "../components/Timeline";
import TimelineSide from "../components/TimelineSide";
import Transport from "../components/Transport";
import type { Job } from "../api/types";
import { useClaimAnnouncements, useSpeechQueue } from "../lib/announce";
import { describeError } from "../lib/errors";
import { useJobStats } from "../lib/jobs";
import {
  mapState,
  nextCheck,
  preRoll,
  resolveSelection,
  selectionTime,
  stepDrop,
  toCheck,
  type Selection,
} from "../lib/songMap";
import { useAnalysis } from "../lib/useAnalysis";
import VideoGrid, { type VideoEvents } from "../components/VideoGrid";
import { failedSyncTargets } from "../lib/attention";
import { MasterClock, type AudioLike } from "../lib/clock";
import { PlaybackController, type Follower, type FollowerVideo } from "../lib/playback";
import { isTyping, modalOpen } from "../lib/shortcuts";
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
  type View,
} from "../lib/timeline";
import { useMasterPeaks } from "../lib/useMasterPeaks";
import { useProjectContext } from "../lib/useProject";

/** Followers seek at most this often while he drags the playhead. */
const SCRUB_THROTTLE_MS = 100;
const J_BACK_S = 5;
const ZOOM_STEP = 2;
const DEFAULT_FPS = { num: 30, den: 1 };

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

/** Stop a media element downloading once it leaves the page. */
function release(el: HTMLMediaElement) {
  el.pause();
  el.removeAttribute("src");
  el.load();
}

export default function TimelineScreen() {
  const { project, jobs, readOnly } = useProjectContext();
  const fps = project.settings.fps ?? DEFAULT_FPS;
  const frame = fps.den / fps.num;
  const lanes = useMemo(() => laneData(project, jobs), [project, jobs]);
  const masterDuration = project.master_audio?.duration_s ?? 0;
  const master: MasterState = !project.master_audio ? "unset" : project.master_offline ? "offline" : "ok";
  // by value: lanes are recomputed on every job event, and a new extent object must not move the clock
  const rawExtent = timelineExtent(masterDuration, lanes);
  const extent = useMemo<View>(() => ({ start: rawExtent.start, end: rawExtent.end }), [rawExtent.start, rawExtent.end]);
  const outputAspect = project.settings.width / project.settings.height || 16 / 9;
  const counts = summaryCounts(project, jobs);
  const gate = gateText({ needs_review: counts.needs_review, manual_required: counts.manual_required, failed: failedSyncTargets(jobs).size });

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

  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [masterBuffering, setMasterBuffering] = useState(false);
  /** The audio refused to play (a hand-over or a press of Play): the clock stopped; say so. */
  const [playError, setPlayError] = useState(false);
  const [spoken, setSpoken] = useState("");
  const spokenFlip = useRef(false);

  // ---- followers: one <video> per recording with a proxy, registered by the grid ----
  const videos = useRef(new Map<string, HTMLVideoElement>());
  const followerInputs = useRef({ lanes, sync: project.sync });
  followerInputs.current = { lanes, sync: project.sync };
  const rebuildFollowers = useCallback(() => {
    const { lanes: ls, sync } = followerInputs.current;
    const list: Follower[] = [];
    for (const l of ls)
      for (const b of l.blocks) {
        const el = videos.current.get(b.recId);
        const s = sync[b.recId];
        const rec = l.camera.recordings.find((r) => r.id === b.recId);
        if (el && s && rec) list.push({ recId: b.recId, sync: s, duration: rec.duration_s, video: mediaAdapter(el) });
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
      onSeeked: (recId) => controller.onSeeked(recId),
    }),
    [controller, rebuildFollowers],
  );

  // ---- view: null = fit the whole set ----
  const [widthPx, setWidthPx] = useState(0);
  const [explicitView, setExplicitView] = useState<View | null>(null);
  const view = explicitView ? clampView(explicitView, extent) : extent;
  const minS = minSpan(widthPx, fps);
  const [following, setFollowing] = useState(true);
  const live = useRef({ view, extent, minS, t, playing, masterDuration, frame, following });
  live.current = { view, extent, minS, t, playing, masterDuration, frame, following };
  /** Updates `live` at once too, so keys pressed before the next render (auto-repeat) build on each other. */
  const applyView = useCallback((v: View | null) => {
    live.current.view = v ?? live.current.extent;
    setExplicitView(v);
  }, []);
  const applyT = useCallback((x: number) => {
    live.current.t = x;
    setT(x);
  }, []);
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
      const anchor = k.t >= k.view.start && k.t <= k.view.end ? k.t : (k.view.start + k.view.end) / 2;
      zoomAround(factor, anchor);
    },
    [zoomAround],
  );
  const pan = useCallback(
    (dt: number) => {
      setFollow(false); // a manual pan stops auto-follow until the next play or "Follow"
      applyView(panBy(live.current.view, dt, live.current.extent));
    },
    [applyView, setFollow],
  );
  const fit = useCallback(() => applyView(null), [applyView]);
  const followNow = useCallback(() => {
    setFollow(true);
    const k = live.current;
    const span = k.view.end - k.view.start;
    applyView(clampView({ start: k.t - span / 2, end: k.t + span / 2 }, k.extent));
  }, [applyView, setFollow]);

  // ---- seeking: anywhere in the extent (cameras run before and after the master) ----
  const seekTo = useCallback(
    (x: number) => {
      controller.seek(x);
      const target = clock.currentTime; // clamped to the extent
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
  const step = useCallback(() => {
    clock.update();
    if (!clock.running) {
      stopLoop(); // reached the end of the extent, or the audio refused to play
      return;
    }
    controller.tick();
    const now = clock.currentTime;
    applyT(now);
    if (live.current.following) {
      const next = followView(live.current.view, now, live.current.extent);
      if (next) applyView(next);
    }
    raf.current = requestAnimationFrame(step);
  }, [clock, controller, applyT, applyView, stopLoop]);

  const playBlocked =
    master === "unset"
      ? "Set the master audio to play."
      : master === "offline"
        ? "Master audio is offline. Connect the drive."
        : loadError
          ? "Couldn't load the master audio."
          : null;
  const play = useCallback(() => {
    if (playBlocked || live.current.playing) return;
    setPlayError(false);
    if (clock.currentTime >= live.current.extent.end - 1e-3) seekTo(live.current.extent.start);
    clock.play();
    setFollow(true);
    setPlaying(true);
    live.current.playing = true;
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(step);
  }, [playBlocked, clock, seekTo, setFollow, step]);
  const pause = useCallback(() => {
    clock.pause();
    stopLoop();
  }, [clock, stopLoop]);
  const toggle = useCallback(() => (live.current.playing ? pause() : play()), [play, pause]);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  const resumeAfterScrub = useRef(false);
  const onScrub = useCallback(
    (x: number, phase: "start" | "move" | "end") => {
      if (phase === "start") {
        resumeAfterScrub.current = live.current.playing;
        if (live.current.playing) pause();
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
  const activeKey = lanes.map((l) => `${l.camera.id}=${activeBlock(l.blocks, t)?.recId ?? ""}`).join("|");
  const active = useMemo(() => {
    const out: Record<string, string | null> = {};
    for (const part of activeKey.split("|")) {
      const [cam, rec] = part.split("=");
      if (cam) out[cam] = rec || null;
    }
    return out;
  }, [activeKey]);

  // ---- song map: the analysis, its state, the selection (kept by kind and time, never by id) ----
  const [mapSpoken, sayMap] = useSpeechQueue();
  useClaimAnnouncements("analyze"); // "Music analysis done: 9 drops, 1 song." is said here, with the result
  const analysis = useAnalysis(project.id, {
    masterKey: `${project.master_audio?.path ?? ""}|${project.master_offline}`,
    onAnnounce: sayMap,
  });
  const ms = useMemo(
    () =>
      mapState(analysis.view, {
        masterSet: master !== "unset", masterOffline: project.master_offline, engineLost: readOnly, fetchError: analysis.error !== null,
      }),
    [analysis.view, analysis.error, master, project.master_offline, readOnly],
  );
  const mapData = ms.data;
  const [selection, setSelection] = useState<Selection | null>(null);
  const resolved = useMemo(() => (mapData ? resolveSelection(mapData, selection) : null), [mapData, selection]);
  useEffect(() => {
    // the item is gone (merged, removed, re-analysed away): back to the summary
    if (selection && mapData && !resolved) setSelection(null);
  }, [selection, mapData, resolved]);
  const select = useCallback<SelectFn>(
    (sel, seekT) => {
      setSelection(sel);
      if (seekT !== null) seekTo(seekT);
    },
    [seekTo],
  );
  const checkNext = useCallback(() => {
    if (!mapData) return;
    const ref = resolved && (resolved.kind === "drop" || resolved.kind === "contested") ? selectionTime(resolved) : live.current.t;
    const c = nextCheck(toCheck(mapData), ref);
    if (c) select({ kind: c.kind, t: c.t }, c.t);
  }, [mapData, resolved, select]);
  const rerunBlocked = ms.rerunBlocked;
  // the head's confirm dialog shows its own error: this one is for the panel and lane-note buttons only
  const rerunFromDialog = useCallback(async () => {
    await analysis.reanalyze();
  }, [analysis]);
  const [rerunError, setRerunError] = useState<string | null>(null);
  const rerunNow = useCallback(() => {
    setRerunError(null);
    analysis.reanalyze().catch((e) => setRerunError(describeError(e, "Couldn't start the music analysis. Try again.")));
  }, [analysis]);
  // a job that started (or a state that moved on) makes a start error old news
  useEffect(() => setRerunError(null), [analysis.view?.job_id, ms.phase]);
  const reload = useCallback(() => void analysis.refetch(), [analysis]);
  const jobStats = useJobStats(jobs);
  const analysisJob = useMemo<Job | null>(() => {
    const v = analysis.view;
    if (!v || typeof v.progress !== "number") return null;
    return {
      id: v.job_id ?? "analysis", kind: "analyze", project_id: project.id, target: null,
      status: ms.phase === "queued" ? "queued" : "running", progress: v.progress, message: v.message ?? "", error: null,
    };
  }, [analysis.view, ms.phase, project.id]);

  // ---- keys ----
  const edges = useMemo(() => coverageEdges(lanes, masterDuration), [lanes, masterDuration]);
  const keys = useRef({ toggle, play, pause, seekTo, zoomAtPlayhead, fit, edges, maximised, mapData, resolved, select, checkNext });
  keys.current = { toggle, play, pause, seekTo, zoomAtPlayhead, fit, edges, maximised, mapData, resolved, select, checkNext };
  useEffect(() => {
    let swallowSpaceUp = false;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (modalOpen()) return;
        if (keys.current.maximised) setMaximised(null);
        // a popover or menu closes first (its own handler); a field reverts first
        else if (!document.querySelector(".popover, .menu") && !isTyping(e.target)) setSelection(null);
        return;
      }
      if (modalOpen() || isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = keys.current;
      // song map keys: ⇧N, [ ], A (by e.code: the bracket keys move with the keyboard layout)
      if (k.mapData) {
        const sel = k.resolved;
        const dropRef = sel && (sel.kind === "drop" || sel.kind === "possible") ? sel.drop.t : live.current.t;
        if (e.shiftKey && e.code === "KeyN") {
          e.preventDefault();
          k.checkNext();
          return;
        }
        if (!e.shiftKey && (e.code === "BracketLeft" || e.code === "BracketRight")) {
          e.preventDefault();
          const d = stepDrop(k.mapData.drops, dropRef, e.code === "BracketRight" ? 1 : -1);
          if (d) k.select({ kind: d.visible ? "drop" : "possible", t: d.t }, d.t);
          return;
        }
        if (!e.shiftKey && e.code === "KeyA" && sel) {
          e.preventDefault();
          k.seekTo(preRoll(k.mapData.grid, selectionTime(sel)));
          k.play();
          return;
        }
      }
      const now = live.current.t;
      const fr = live.current.frame;
      const act = (fn: () => void) => {
        e.preventDefault();
        fn();
      };
      // e.code first for the punctuation keys: their e.key varies with the keyboard layout
      const key = e.code === "Backslash" ? "\\" : e.code === "Equal" ? "=" : e.code === "Minus" ? "-" : e.key;
      switch (key) {
        case " ":
          swallowSpaceUp = true; // a focused button would otherwise activate on keyup
          return act(k.toggle);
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
      if (e.code === "KeyK") act(k.pause);
      else if (e.code === "KeyL") act(k.play);
      else if (e.code === "KeyJ") act(() => k.seekTo(now - J_BACK_S));
      else if (e.code === "KeyT")
        act(() => {
          // a zero-width toggle makes the same time re-read
          spokenFlip.current = !spokenFlip.current;
          setSpoken(signedTimecode(now, fps) + (spokenFlip.current ? "​" : ""));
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
  }, [fps]);

  const peaks = useMasterPeaks(project.id, master === "ok", view, masterDuration, widthPx);
  const maxS = extent.end - extent.start;
  const span = view.end - view.start;
  const canZoom = master !== "unset" && widthPx > 0 && maxS > minS;

  return (
    <div className="tl-screen">
      <h1 className="sr-only">Timeline</h1>
      <span className="sr-only" aria-live="polite" data-testid="tl-live">
        {spoken}
      </span>
      <span className="sr-only" aria-live="polite" data-testid="song-map-live">
        {mapSpoken}
      </span>
      {master === "ok" && <audio ref={audioRef} src={api.masterUrl(project.id)} preload="auto" />}

      {master === "unset" && (
        <div className="notice stack-gap" role="status">
          <span className="grow">Set the master audio on Import. It's the clock for this timeline.</span>
          <Link to={`/p/${project.id}/import`}>Go to Import</Link>
        </div>
      )}
      {master !== "unset" && gate && (
        <div className="notice stack-gap" role="status">
          <span className="wi warn" aria-hidden="true">
            ▲
          </span>
          <span className="grow">
            {`${gate}.`} Spot-check here or <Link to={`/p/${project.id}/sync`}>Go to sync review</Link>
          </span>
        </div>
      )}
      {lanes.length === 0 && (
        <div className="notice stack-gap" role="status">
          <span className="grow">
            Nothing on the timeline yet. <Link to={`/p/${project.id}/import`}>Add footage on Import</Link>.
          </span>
        </div>
      )}

      {lanes.length > 0 && (
        <VideoGrid
          lanes={lanes}
          projectId={project.id}
          sync={project.sync}
          fps={fps}
          active={active}
          outputAspect={outputAspect}
          selectedCam={selectedCam}
          maximised={maximised}
          onSelect={setSelectedCam}
          onToggleMax={toggleMax}
          events={events}
        />
      )}

      <Transport
        playing={playing}
        t={t}
        duration={masterDuration}
        fps={fps}
        blocked={playBlocked}
        onRetryLoad={loadError && master === "ok" ? retryLoad : null}
        note={playError ? "Couldn't play the master audio. Press Play to try again." : masterBuffering ? "Buffering master…" : null}
        onToggle={toggle}
        zoomPos={spanToSlider(span, minS, maxS)}
        visibleS={span}
        onZoomPos={(pos) => zoomAtPlayhead(span / sliderToSpan(pos, minS, maxS))}
        onZoomStep={(dir) => zoomAtPlayhead(dir > 0 ? ZOOM_STEP : 1 / ZOOM_STEP)}
        onFit={fit}
        canZoom={canZoom}
        onFollow={following ? null : followNow}
      />

      <div className={master === "unset" ? "tl-body solo" : "tl-body"}>
      <Timeline
        projectId={project.id}
        lanes={lanes}
        view={view}
        extent={extent}
        widthPx={widthPx}
        onWidth={setWidthPx}
        t={t}
        playing={playing}
        fps={fps}
        masterDuration={masterDuration}
        master={master}
        peaks={peaks}
        selectedCam={selectedCam}
        onScrub={onScrub}
        onSeek={seekTo}
        onZoomAt={zoomAround}
        onPan={pan}
        songMap={{
          head: <SongMapHead state={ms} onRerun={rerunFromDialog} rerunBlocked={rerunBlocked} />,
          strip: (
            <SongMapStrip
              state={ms}
              view={view}
              widthPx={widthPx}
              selection={resolved}
              rawSelection={selection}
              onSelect={select}
              onRerun={rerunNow}
              onReload={reload}
              rerunBlocked={rerunBlocked}
              masterDuration={masterDuration}
            />
          ),
          masterOverlay: <DropLines data={mapData} view={view} widthPx={widthPx} dim={ms.dim} />,
          grid: mapData?.grid ?? null,
          gridDim: ms.dim,
        }}
      />
      {master !== "unset" && (
        <TimelineSide
          state={ms}
          selection={resolved}
          onSelect={select}
          onCheckNext={checkNext}
          onRerun={rerunNow}
          onReload={reload}
          rerunBlocked={rerunBlocked}
          rerunError={rerunError}
          job={analysisJob}
          etaMin={analysisJob ? (jobStats.jobEta[analysisJob.id] ?? null) : null}
        />
      )}
      </div>
    </div>
  );
}
